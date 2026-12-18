// Inspects one managed skill copy via stat fast-paths and stages a contained copy when needed.
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { StagedManagedSkillCopy } from './bot-skill-copy-commit'
import { matchesManagedCopyDigest, type ManagedSkillCopyEntry } from './bot-skill-copy-manifest'
import { copySkillTreeContained } from './bot-skill-copy-stage'
import {
  removeStagedDirContained,
  verifyRealAgentSkillsDir,
  type DirIdentity
} from './bot-skill-copy-staging-guard'
import { readSkillTreeDigestFast, shouldPersistStatUpdate } from './bot-skill-copy-stat-cache'
import { fingerprintSkillTree, inspectPathState, sameSkillPath } from './bot-skill-copy-tree'

export type PrepareManagedCopyResult =
  | { status: 'staged'; copy: StagedManagedSkillCopy }
  | { status: 'unchanged'; updatedEntry?: ManagedSkillCopyEntry }
  | { status: 'missing' }
  | { status: 'unreadable' }
  | { status: 'user-owned' }
  | { status: 'limit-exceeded' }
  | { status: 'skipped' }

function mapSourceFailure(status: 'invalid' | 'limit' | 'unreadable'): {
  status: 'unreadable' | 'limit-exceeded' | 'skipped'
} {
  if (status === 'unreadable') {
    return { status: 'unreadable' }
  }
  return { status: status === 'limit' ? 'limit-exceeded' : 'skipped' }
}

export type PrepareManagedCopyArgs = {
  home: string
  realHome: string
  source: string
  agentSkillsDir: string
  agentSkillsDirIdentity: DirIdentity
  entry: string
  previousName: string | undefined
  recorded: ManagedSkillCopyEntry | undefined
  createIfMissing: boolean
  platform: NodeJS.Platform
}

export type InspectManagedCopyResult =
  | Exclude<PrepareManagedCopyResult, { status: 'staged' }>
  | {
      status: 'needs-stage'
      mode: 'missing' | 'replace-link' | 'replace-copy'
      liveDigest?: string
    }

/** Read-only inspection via stat fast-paths; safe to run concurrently without staging scratch. */
export async function inspectManagedSkillCopy(
  args: PrepareManagedCopyArgs
): Promise<InspectManagedCopyResult> {
  const { home, realHome, source, agentSkillsDir, agentSkillsDirIdentity } = args
  const { entry, recorded, createIfMissing, platform } = args
  const dest = join(agentSkillsDir, entry)
  const destState = await inspectPathState(dest)
  if (destState.state === 'unreadable') {
    return { status: 'unreadable' }
  }
  const verifyParent = () =>
    verifyRealAgentSkillsDir(home, realHome, agentSkillsDir, agentSkillsDirIdentity)
  let mode: 'missing' | 'replace-link' | 'replace-copy'
  let liveDigest: string | undefined

  if (destState.state === 'missing') {
    if (!(await verifyParent())) {
      return { status: 'skipped' }
    }
    if (!createIfMissing) {
      return { status: 'missing' }
    }
    mode = 'missing'
  } else if (destState.stat.isSymbolicLink()) {
    if (!(await verifyParent())) {
      return { status: 'skipped' }
    }
    if (!createIfMissing) {
      return { status: recorded ? 'user-owned' : 'skipped' }
    }
    const resolved = await realpath(dest).catch(() => null)
    if (!sameSkillPath(resolved, source, platform)) {
      return { status: recorded ? 'user-owned' : 'skipped' }
    }
    mode = 'replace-link'
  } else if (destState.stat.isDirectory()) {
    if (!recorded) {
      return (await verifyParent()) ? { status: 'user-owned' } : { status: 'skipped' }
    }
    const cleanRecord =
      recorded.previousDigest === undefined && recorded.pendingBackup === undefined
    const current = await readSkillTreeDigestFast({
      dir: dest,
      allowSkippedLinks: false,
      expectedDigest: cleanRecord ? recorded.digest : undefined,
      recordedStat: cleanRecord ? recorded.destStat : undefined,
      platform
    })
    if (current.status === 'unreadable') {
      return { status: 'unreadable' }
    }
    if (current.status === 'limit') {
      return { status: 'limit-exceeded' }
    }
    if (current.status !== 'ok' || !matchesManagedCopyDigest(recorded, current.digest)) {
      return (await verifyParent()) ? { status: 'user-owned' } : { status: 'skipped' }
    }
    liveDigest = current.digest
    const canTrustSourceStat = cleanRecord && recorded.digest === liveDigest
    const sourceResult = await readSkillTreeDigestFast({
      dir: source,
      allowSkippedLinks: true,
      expectedDigest: canTrustSourceStat ? liveDigest : undefined,
      recordedStat: canTrustSourceStat ? recorded.sourceStat : undefined,
      platform
    })
    if (sourceResult.status !== 'ok') {
      return mapSourceFailure(sourceResult.status)
    }
    if (sourceResult.digest === liveDigest) {
      const persistDest = shouldPersistStatUpdate(recorded.destStat, current.stat)
      const persistSource = shouldPersistStatUpdate(recorded.sourceStat, sourceResult.stat)
      if (!cleanRecord || recorded.digest !== liveDigest || persistDest || persistSource) {
        if (!(await verifyParent())) {
          return { status: 'skipped' }
        }
        if (!sameSkillPath(await realpath(dest).catch(() => null), dest, platform)) {
          return { status: 'user-owned' }
        }
        const destStat = persistDest ? current.stat : recorded.destStat
        const sourceStat = persistSource ? sourceResult.stat : recorded.sourceStat
        return {
          status: 'unchanged',
          updatedEntry: {
            digest: liveDigest,
            ...(recorded.cleanupBackups ? { cleanupBackups: recorded.cleanupBackups } : {}),
            ...(destStat ? { destStat } : {}),
            ...(sourceStat ? { sourceStat } : {})
          }
        }
      }
      return { status: 'unchanged' }
    }
    if (!(await verifyParent())) {
      return { status: 'skipped' }
    }
    if (!sameSkillPath(await realpath(dest).catch(() => null), dest, platform)) {
      return { status: 'user-owned' }
    }
    mode = 'replace-copy'
  } else {
    if (!(await verifyParent())) {
      return { status: 'skipped' }
    }
    return { status: recorded ? 'user-owned' : 'skipped' }
  }
  return { status: 'needs-stage', mode, liveDigest }
}

/** Stages one inspected skill copy on disk sequentially so peak scratch stays <= 64 MiB. */
export async function stageManagedSkillCopy(
  args: PrepareManagedCopyArgs,
  plan: { mode: 'missing' | 'replace-link' | 'replace-copy'; liveDigest?: string }
): Promise<PrepareManagedCopyResult> {
  const { home, realHome, source, agentSkillsDir, agentSkillsDirIdentity } = args
  const { entry, previousName, recorded, platform } = args
  const { mode, liveDigest } = plan
  const dest = join(agentSkillsDir, entry)

  if (mode !== 'replace-copy') {
    const preflight = await fingerprintSkillTree(source, { allowSkippedLinks: true })
    if (preflight.status !== 'ok') {
      return mapSourceFailure(preflight.status)
    }
  }

  // Matches `isSkillStagingEntryName` (`.*.topo-*`) so skill walkers ignore in-flight directories.
  const staged = join(agentSkillsDir, `.${entry}.topo-stage-${process.pid}-${randomUUID()}`)
  const stageStartedAtMs = Date.now()
  let keepStaged = false
  try {
    const copied = await copySkillTreeContained({
      home,
      realHome,
      agentSkillsDir,
      agentSkillsDirIdentity,
      entry,
      source,
      destination: staged,
      platform
    })
    if (copied.status !== 'ok') {
      return { status: copied.status === 'limit' ? 'limit-exceeded' : 'skipped' }
    }
    keepStaged = true
    return {
      status: 'staged',
      copy: {
        mode,
        entry,
        previousName,
        source,
        dest,
        staged,
        stagedDirIdentity: copied.stagedDirIdentity,
        totalBytes: copied.totalBytes,
        previous: recorded,
        liveDigest,
        stagedDigest: copied.digest,
        destStat: copied.destStat
          ? { ...copied.destStat, verifiedAtMs: stageStartedAtMs }
          : undefined,
        sourceStat: { ...copied.sourceStat, verifiedAtMs: stageStartedAtMs },
        published: false
      }
    }
  } finally {
    if (!keepStaged) {
      await removeStagedDirContained(home, realHome, agentSkillsDir, agentSkillsDirIdentity, staged)
    }
  }
}

/** Inspects one skill copy using stat fast-paths and stages a contained copy when needed,
 *  without touching the manifest so all changed skills commit in O(1) durable writes. */
export async function prepareManagedSkillCopy(
  args: PrepareManagedCopyArgs
): Promise<PrepareManagedCopyResult> {
  const inspected = await inspectManagedSkillCopy(args)
  return inspected.status === 'needs-stage' ? stageManagedSkillCopy(args, inspected) : inspected
}
