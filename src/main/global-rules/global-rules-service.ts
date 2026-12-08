import { lstat, readFile, rm, symlink, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import {
  GLOBAL_RULES_TARGETS,
  type GlobalRulesConflictResolution,
  type GlobalRulesMutationResult,
  type GlobalRulesState,
  type GlobalRulesTargetId,
  type GlobalRulesTargetSpec
} from '../../shared/global-rules/global-rules-types'
import { resolveExistingTargetForLink } from './global-rules-conflict'
import { placeLinkOrManagedCopy, refreshManagedCopies } from './global-rules-copies'
import {
  atomicWritePreservingSymlink,
  ensureCanonicalFileExists,
  isMissingError,
  pathsReferToSameFile,
  readCanonicalInfo,
  symlinkDirectlyTargetsCanonical,
  withGlobalRulesLock
} from './global-rules-fs'
import { inspectGlobalRulesTarget } from './global-rules-inspect'
import {
  clearPendingStash,
  isManagedCopyHashMatch,
  readGlobalRulesManifest,
  sha256Buffer,
  writeGlobalRulesManifest
} from './global-rules-manifest'
import {
  collapseHomeDisplayPath,
  pathsEqual,
  resolveCanonicalGlobalRulesPath,
  resolveGlobalRulesBackupDir,
  resolveGlobalRulesManifestPath,
  resolveGlobalRulesTargetPath
} from './global-rules-paths'
import { restoreStashedOrAnnotateError } from './global-rules-place'

export type GlobalRulesServiceDeps = {
  homeDir?: string
  env?: Readonly<Record<string, string | undefined>>
  platform?: NodeJS.Platform
  detectedAgents?: readonly TuiAgent[]
  symlinkFn?: (target: string, path: string, type: 'file') => Promise<void>
  now?: () => Date
}

function targetSpecFor(targetId: GlobalRulesTargetId): GlobalRulesTargetSpec {
  const spec = GLOBAL_RULES_TARGETS.find((entry) => entry.id === targetId)
  if (!spec) {
    throw new Error(`Unknown global rules target: ${targetId}`)
  }
  return spec
}

async function readGlobalRulesStateUnlocked(
  deps: GlobalRulesServiceDeps = {}
): Promise<GlobalRulesState> {
  const homeDir = deps.homeDir ?? homedir()
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const canonicalPath = resolveCanonicalGlobalRulesPath(homeDir, platform)
  const backupDir = resolveGlobalRulesBackupDir(homeDir, platform)
  const manifestPath = resolveGlobalRulesManifestPath(homeDir, platform)
  const detectedSet = new Set<TuiAgent>(deps.detectedAgents ?? [])

  const [canonical, manifest] = await Promise.all([
    readCanonicalInfo(canonicalPath),
    readGlobalRulesManifest(manifestPath)
  ])

  const targets = await Promise.all(
    GLOBAL_RULES_TARGETS.map((spec) =>
      inspectGlobalRulesTarget({
        spec,
        homeDir,
        env,
        platform,
        canonicalPath,
        canonicalHash: canonical.hash,
        manifest,
        detectedSet
      })
    )
  )

  return {
    canonicalPath,
    canonicalDisplayPath: collapseHomeDisplayPath(canonicalPath, homeDir, platform),
    backupDisplayPath: collapseHomeDisplayPath(backupDir, homeDir, platform),
    exists: canonical.exists,
    content: canonical.content,
    updatedAtMs: canonical.updatedAtMs,
    targets
  }
}

export async function readGlobalRulesState(
  deps: GlobalRulesServiceDeps = {}
): Promise<GlobalRulesState> {
  const homeDir = deps.homeDir ?? homedir()
  const platform = deps.platform ?? process.platform
  const canonicalPath = resolveCanonicalGlobalRulesPath(homeDir, platform)
  return withGlobalRulesLock(canonicalPath, platform, () => readGlobalRulesStateUnlocked(deps), {
    allowReadOnlyFallback: true
  })
}

export async function saveGlobalRulesContent(
  content: string,
  deps: GlobalRulesServiceDeps = {}
): Promise<GlobalRulesState> {
  const homeDir = deps.homeDir ?? homedir()
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const canonicalPath = resolveCanonicalGlobalRulesPath(homeDir, platform)
  const manifestPath = resolveGlobalRulesManifestPath(homeDir, platform)
  const now = (deps.now ?? (() => new Date()))()

  return withGlobalRulesLock(canonicalPath, platform, async () => {
    await atomicWritePreservingSymlink(canonicalPath, content)
    await refreshManagedCopies({
      homeDir,
      env,
      platform,
      canonicalPath,
      canonicalContent: content,
      manifestPath,
      now
    })
    return readGlobalRulesStateUnlocked(deps)
  })
}

export async function linkGlobalRulesTarget(
  targetId: GlobalRulesTargetId,
  onConflict: GlobalRulesConflictResolution = 'refuse',
  deps: GlobalRulesServiceDeps = {}
): Promise<GlobalRulesMutationResult> {
  const spec = targetSpecFor(targetId)
  const homeDir = deps.homeDir ?? homedir()
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const canonicalPath = resolveCanonicalGlobalRulesPath(homeDir, platform)
  const backupDir = resolveGlobalRulesBackupDir(homeDir, platform)
  const manifestPath = resolveGlobalRulesManifestPath(homeDir, platform)
  const targetPath = resolveGlobalRulesTargetPath(targetId, homeDir, env, platform)
  const now = (deps.now ?? (() => new Date()))()
  const symlinkFn =
    deps.symlinkFn ?? ((target: string, path: string, type: 'file') => symlink(target, path, type))

  return withGlobalRulesLock(canonicalPath, platform, async () => {
    if (await pathsReferToSameFile(targetPath, canonicalPath, platform)) {
      await ensureCanonicalFileExists(canonicalPath)
      return { state: await readGlobalRulesStateUnlocked(deps) }
    }

    const [canonical, manifest] = await Promise.all([
      readCanonicalInfo(canonicalPath),
      readGlobalRulesManifest(manifestPath)
    ])

    const resolved = await resolveExistingTargetForLink({
      spec,
      homeDir,
      platform,
      canonicalPath,
      backupDir,
      manifestPath,
      targetPath,
      canonicalContent: canonical.content,
      canonicalExists: canonical.exists,
      manifest,
      onConflict,
      now
    })

    try {
      if (!resolved.canonicalExists) {
        await ensureCanonicalFileExists(canonicalPath)
      }
      if (!resolved.alreadyLinked) {
        await placeLinkOrManagedCopy({
          targetId,
          canonicalPath,
          targetPath,
          manifestPath,
          platform,
          symlinkFn,
          now
        })
      }
    } catch (error) {
      if (resolved.stashedPath) {
        await restoreStashedOrAnnotateError(resolved.stashedPath, targetPath, error, () =>
          clearPendingStash(manifestPath, targetId)
        )
      }
      throw error
    }
    if (resolved.stashedPath) {
      await rm(resolved.stashedPath, { force: true }).catch(() => undefined)
      await clearPendingStash(manifestPath, targetId).catch(() => undefined)
    }

    if (onConflict === 'import-and-replace') {
      await refreshManagedCopies({
        homeDir,
        env,
        platform,
        canonicalPath,
        canonicalContent: resolved.canonicalContent,
        manifestPath,
        now
      })
    }

    return {
      state: await readGlobalRulesStateUnlocked(deps),
      ...(resolved.backupPath
        ? {
            backupPath: resolved.backupPath,
            backupDisplayPath: collapseHomeDisplayPath(resolved.backupPath, homeDir, platform)
          }
        : {})
    }
  })
}

export async function unlinkGlobalRulesTarget(
  targetId: GlobalRulesTargetId,
  deps: GlobalRulesServiceDeps = {}
): Promise<GlobalRulesMutationResult> {
  const spec = targetSpecFor(targetId)
  const homeDir = deps.homeDir ?? homedir()
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const canonicalPath = resolveCanonicalGlobalRulesPath(homeDir, platform)
  const manifestPath = resolveGlobalRulesManifestPath(homeDir, platform)
  const targetPath = resolveGlobalRulesTargetPath(targetId, homeDir, env, platform)

  return withGlobalRulesLock(canonicalPath, platform, async () => {
    if (pathsEqual(targetPath, canonicalPath, platform)) {
      throw new Error(
        `Cannot unlink ${spec.displayName}: it points directly to the canonical file.`
      )
    }

    let entry: Awaited<ReturnType<typeof lstat>> | null = null
    try {
      entry = await lstat(targetPath)
    } catch (error) {
      if (!isMissingError(error)) {
        throw error
      }
    }

    if (
      entry &&
      !entry.isSymbolicLink() &&
      (await pathsReferToSameFile(targetPath, canonicalPath, platform))
    ) {
      throw new Error(
        `Cannot unlink ${spec.displayName}: it points directly to the canonical file.`
      )
    }

    const manifest = await readGlobalRulesManifest(manifestPath)
    const display = collapseHomeDisplayPath(targetPath, homeDir, platform)

    if (entry) {
      if (entry.isSymbolicLink()) {
        if (!(await symlinkDirectlyTargetsCanonical(targetPath, canonicalPath, platform))) {
          throw new Error(`Refused to remove ${display}: it does not link to ~/.agents/AGENTS.md.`)
        }
        await unlink(targetPath)
      } else if (entry.isFile()) {
        const record = manifest.copies[targetId]
        const isOwnedCopy =
          record !== undefined &&
          pathsEqual(record.targetPath, targetPath, platform) &&
          isManagedCopyHashMatch(record, sha256Buffer(await readFile(targetPath)))
        if (!isOwnedCopy) {
          throw new Error(`Refused to remove ${display}: file is not managed by Orca.`)
        }
        await unlink(targetPath)
      } else {
        throw new Error(`Refused to remove ${display}: unsupported file type.`)
      }
    }

    if (manifest.copies[targetId]) {
      delete manifest.copies[targetId]
      await writeGlobalRulesManifest(manifestPath, manifest)
    }

    return { state: await readGlobalRulesStateUnlocked(deps) }
  })
}
