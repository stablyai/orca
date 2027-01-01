// Coordinates batched staging, O(1) manifest persistence, read normalization, and fallback linking
// for Orca-managed real directory copies of a bot's own skills under `.agents/skills`.
import { lstat, realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { BOT_OWN_SKILLS_FOLDER } from '#shared/bots/sharing/bot-package'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'
import { commitManagedSkillCopies, type StagedManagedSkillCopy } from './bot-skill-copy-commit'
import {
  dropManagedCopyTracking,
  matchesManagedCopyDigest,
  readManagedSkillCopies,
  type ManagedSkillCopyEntry,
  type ManagedSkillCopyMap
} from './bot-skill-copy-manifest'
import {
  inspectManagedSkillCopy,
  stageManagedSkillCopy,
  type InspectManagedCopyResult,
  type PrepareManagedCopyArgs
} from './bot-skill-copy-prepare'
import { dirIdentityOf, removeStagedDirContained } from './bot-skill-copy-staging-guard'
import { readSkillTreeDigestFast } from './bot-skill-copy-stat-cache'
import {
  normalizeSkillEntryKey,
  relativeWithinSkillFolder,
  sameSkillPath,
  SKILL_COPY_LIMITS
} from './bot-skill-copy-tree'
import type { ScannedSkill } from './bot-skill-projects'

export { recoverPendingSkillCopyBackups } from './bot-skill-copy-recovery'
export { pruneOrphanedSkillCopies } from './bot-skill-copy-staging-guard'

// Flushing once staged bytes reach 32 MiB keeps peak scratch <= 64 MiB (each valid skill <= 32 MiB)
// while keeping normal launches at O(1) manifest writes.
const MAX_STAGED_BATCH_BYTES = 64 * 1024 * 1024
const FLUSH_STAGED_BATCH_THRESHOLD = MAX_STAGED_BATCH_BYTES - SKILL_COPY_LIMITS.maximumTotalBytes
const SKILL_COPY_INSPECT_CONCURRENCY = 4

async function* mapInChunks<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>) {
  for (let i = 0; i < items.length; i += size) {
    const chunk = items.slice(i, i + size)
    const results = await Promise.all(chunk.map(run))
    for (let j = 0; j < chunk.length; j += 1) {
      yield { item: chunk[j], result: results[j] }
    }
  }
}

function indexByKey<T>(
  entries: Iterable<[string, T]>,
  platform: NodeJS.Platform
): Map<string, { name: string; record: T }> {
  return new Map(
    [...entries].map(([name, record]) => [normalizeSkillEntryKey(name, platform), { name, record }])
  )
}

/** Coordinates batched staging, O(1) manifest persistence, and fallback linking for `.agents/skills`. */
export async function syncManagedAgentSkillsFolder(args: {
  home: string
  realHome: string
  folder: string
  targetDir: string
  skills: readonly { entry: string }[]
  recorded: ManagedSkillCopyMap | null
  manifestDirty: boolean
  copyAgentsFolder: boolean
  platform: NodeJS.Platform
  createLink: (source: string, target: string, entry: string) => Promise<void>
  onIncomplete?: () => void
}): Promise<void> {
  const { home, realHome, folder, targetDir, skills, recorded, copyAgentsFolder, platform } = args
  const { onIncomplete } = args
  let manifestDirty = args.manifestDirty
  const parentIdentity = await lstat(targetDir, { bigint: true })
    .then(dirIdentityOf)
    .catch(() => null)
  const recordedByKey = recorded ? indexByKey(recorded, platform) : null
  const stagedCopies: StagedManagedSkillCopy[] = []
  const missingLinks: { source: string; target: string; entry: string }[] = []
  let stagedBytes = 0
  const flushBatch = async () => {
    if (!recorded || !parentIdentity || (stagedCopies.length === 0 && !manifestDirty)) {
      return
    }
    const batch = stagedCopies.splice(0)
    stagedBytes = 0
    await commitManagedSkillCopies({
      home,
      realHome,
      agentSkillsDir: targetDir,
      parentIdentity,
      recorded,
      manifestDirty,
      stagedCopies: batch,
      platform,
      onIncomplete
    })
    manifestDirty = false
  }
  try {
    const buildArgs = (
      skill: { entry: string },
      existingRecord: { name: string; record: ManagedSkillCopyEntry } | undefined,
      dirIdentity: NonNullable<typeof parentIdentity>
    ): PrepareManagedCopyArgs => ({
      home,
      realHome,
      source: join(realHome, BOT_OWN_SKILLS_FOLDER, skill.entry),
      agentSkillsDir: targetDir,
      agentSkillsDirIdentity: dirIdentity,
      entry: skill.entry,
      previousName: existingRecord?.name,
      recorded: existingRecord?.record,
      createIfMissing: copyAgentsFolder,
      platform
    })
    const startInspect = (skill: {
      entry: string
    }): Promise<InspectManagedCopyResult | { error: unknown } | null> => {
      const existingRecord = recordedByKey?.get(normalizeSkillEntryKey(skill.entry, platform))
      if (
        !recorded ||
        !parentIdentity ||
        existingRecord?.record.pendingBackup ||
        (!copyAgentsFolder && !existingRecord)
      ) {
        return Promise.resolve(null)
      }
      return inspectManagedSkillCopy(buildArgs(skill, existingRecord, parentIdentity)).catch(
        (error: unknown) => ({ error })
      )
    }
    for await (const { item: skill, result } of mapInChunks(
      skills,
      SKILL_COPY_INSPECT_CONCURRENCY,
      startInspect
    )) {
      const source = join(realHome, BOT_OWN_SKILLS_FOLDER, skill.entry)
      const target = join(targetDir, skill.entry)
      const existingRecord = recordedByKey?.get(normalizeSkillEntryKey(skill.entry, platform))
      if (existingRecord?.record.pendingBackup) {
        continue
      }
      if (!copyAgentsFolder && existingRecord === undefined) {
        await args.createLink(source, target, skill.entry)
        continue
      }
      if (!recorded || !parentIdentity) {
        console.warn('[bots] skill copy manifest unreadable; skipping sync', folder, skill.entry)
        onIncomplete?.()
        continue
      }
      if (result && 'error' in result) {
        console.warn('[bots] a skill copy could not be staged', folder, skill.entry, result.error)
        onIncomplete?.()
      } else if (result) {
        let outcome: Awaited<ReturnType<typeof stageManagedSkillCopy>>
        try {
          outcome =
            result.status === 'needs-stage'
              ? await stageManagedSkillCopy(
                  buildArgs(skill, existingRecord, parentIdentity),
                  result
                )
              : result
        } catch (error) {
          console.warn('[bots] a skill copy could not be staged', folder, skill.entry, error)
          onIncomplete?.()
          continue
        }
        if (outcome.status === 'staged') {
          stagedCopies.push(outcome.copy)
          stagedBytes += outcome.copy.totalBytes
          if (stagedBytes >= FLUSH_STAGED_BATCH_THRESHOLD) {
            await flushBatch()
          }
        } else if (outcome.status === 'unreadable') {
          onIncomplete?.()
        } else if (outcome.status === 'limit-exceeded') {
          console.warn('[bots] skill copy skipped: exceeds limits', folder, skill.entry)
        } else if (outcome.status !== 'skipped') {
          manifestDirty =
            updateCopyTracking(recorded, skill.entry, existingRecord, outcome) || manifestDirty
          if (outcome.status === 'missing') {
            missingLinks.push({ source, target, entry: skill.entry })
          }
        }
      }
    }
    await flushBatch()
    for (const link of missingLinks) {
      await args.createLink(link.source, link.target, link.entry)
    }
  } catch (error) {
    console.warn('[bots] skill copies could not be committed', folder, error)
    onIncomplete?.()
  } finally {
    for (const item of parentIdentity ? stagedCopies : []) {
      if (!item.published) {
        await removeStagedDirContained(
          home,
          realHome,
          targetDir,
          parentIdentity!,
          item.staged,
          item.stagedDirIdentity
        )
      }
    }
  }
}

/** Brings the manifest in line with a copy that needs no new one; true when the manifest changed. */
function updateCopyTracking(
  recorded: ManagedSkillCopyMap,
  entry: string,
  existingRecord: { name: string; record: ManagedSkillCopyEntry } | undefined,
  outcome: Extract<
    Awaited<ReturnType<typeof stageManagedSkillCopy>>,
    { status: 'unchanged' | 'user-owned' | 'missing' }
  >
): boolean {
  if (outcome.status !== 'unchanged') {
    return existingRecord
      ? dropManagedCopyTracking(recorded, existingRecord.name, existingRecord.record, entry)
      : false
  }
  const nextEntry = outcome.updatedEntry ?? existingRecord?.record
  if (!nextEntry || (!outcome.updatedEntry && existingRecord?.name === entry)) {
    return false
  }
  if (existingRecord && existingRecord.name !== entry) {
    recorded.delete(existingRecord.name)
  }
  recorded.set(entry, nextEntry)
  return true
}

/** Maps skills discovered inside pristine managed copies under `.agents/skills` back to their
 *  canonical `skills/<entry>` folders (and hides orphaned pristine copies) for Settings and Share. */
export async function normalizeManagedAgentSkills(args: {
  home: string
  realHome: string
  ownSkills: readonly (ScannedSkill & { entry: string })[]
  scanned: readonly ScannedSkill[]
  platform: NodeJS.Platform
  signal?: AbortSignal
}): Promise<ScannedSkill[]> {
  const { home, realHome, ownSkills, scanned, platform, signal } = args
  if (scanned.length === 0) {
    return []
  }
  const manifest = await readManagedSkillCopies(home, realHome)
  if (
    manifest.status !== 'ok' ||
    manifest.entries.size === 0 ||
    (await realFolderUnderRoot(home, realHome, ['.agents', 'skills'])) !== 'real'
  ) {
    return [...scanned]
  }
  const agentSkillsDir = join(realHome, '.agents', 'skills')
  const manifestByKey = indexByKey(manifest.entries.entries(), platform)
  const ownByKey = new Map(
    ownSkills.map((skill) => [normalizeSkillEntryKey(skill.entry, platform), skill])
  )
  const pristineCache = new Map<string, boolean>()
  const isPristineCopy = async (entry: string, record: ManagedSkillCopyEntry): Promise<boolean> => {
    const cached = pristineCache.get(entry)
    if (cached !== undefined) {
      return cached
    }
    const copyDir = join(agentSkillsDir, entry)
    const entryStat = await lstat(copyDir).catch(() => null)
    let ok = false
    if (
      entryStat !== null &&
      entryStat.isDirectory() &&
      !entryStat.isSymbolicLink() &&
      sameSkillPath(await realpath(copyDir).catch(() => null), copyDir, platform)
    ) {
      const cleanRecord = record.previousDigest === undefined && record.pendingBackup === undefined
      const result = await readSkillTreeDigestFast({
        dir: copyDir,
        allowSkippedLinks: false,
        expectedDigest: cleanRecord ? record.digest : undefined,
        recordedStat: cleanRecord ? record.destStat : undefined,
        platform,
        signal
      })
      ok = result.status === 'ok' && matchesManagedCopyDigest(record, result.digest)
    }
    pristineCache.set(entry, ok)
    return ok
  }

  const result: ScannedSkill[] = []
  for (const skill of scanned) {
    signal?.throwIfAborted()
    const relFromAgentDir = relativeWithinSkillFolder(agentSkillsDir, skill.folder, platform)
    if (relFromAgentDir) {
      const sepIndex = relFromAgentDir.indexOf(sep)
      const topEntry = sepIndex === -1 ? relFromAgentDir : relFromAgentDir.slice(0, sepIndex)
      const nestedRel = sepIndex === -1 ? '' : relFromAgentDir.slice(sepIndex + 1)
      const hit = manifestByKey.get(normalizeSkillEntryKey(topEntry, platform))
      if (hit && (await isPristineCopy(hit.name, hit.record))) {
        const source = ownByKey.get(normalizeSkillEntryKey(hit.name, platform))
        if (source) {
          const folder = nestedRel ? join(source.folder, nestedRel) : source.folder
          result.push({ ...skill, folder, skillFile: join(folder, 'SKILL.md') })
        }
        continue
      }
    }
    result.push(skill)
  }
  return result
}
