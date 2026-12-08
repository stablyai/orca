import { lstat, readFile } from 'node:fs/promises'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type {
  GlobalRulesTargetSpec,
  GlobalRulesTargetState
} from '../../shared/global-rules/global-rules-types'
import {
  isMissingError,
  pathsReferToSameFile,
  readPreview,
  symlinkDirectlyTargetsCanonical
} from './global-rules-fs'
import {
  isManagedCopyHashMatch,
  sha256Buffer,
  type GlobalRulesManifest
} from './global-rules-manifest'
import {
  collapseHomeDisplayPath,
  pathsEqual,
  resolveGlobalRulesTargetPath
} from './global-rules-paths'

export async function inspectGlobalRulesTarget(args: {
  spec: GlobalRulesTargetSpec
  homeDir: string
  env: Readonly<Record<string, string | undefined>>
  platform: NodeJS.Platform
  canonicalPath: string
  canonicalHash: string | null
  manifest: GlobalRulesManifest
  detectedSet: ReadonlySet<TuiAgent>
}): Promise<GlobalRulesTargetState> {
  const { spec, homeDir, env, platform, canonicalPath, canonicalHash, manifest, detectedSet } = args
  const targetPath = resolveGlobalRulesTargetPath(spec.id, homeDir, env, platform)
  const displayPath = collapseHomeDisplayPath(targetPath, homeDir, platform)
  const detectedAgents = spec.agents.filter((agent) => detectedSet.has(agent))
  const base = {
    id: spec.id,
    displayName: spec.displayName,
    agents: [...spec.agents],
    detectedAgents,
    iconAgent: spec.iconAgent,
    installed: detectedAgents.length > 0,
    targetPath,
    displayPath
  }

  if (pathsEqual(targetPath, canonicalPath, platform)) {
    return { ...base, status: 'linked', linkMode: 'canonical' }
  }

  let entry
  try {
    entry = await lstat(targetPath)
  } catch (error) {
    if (isMissingError(error)) {
      return { ...base, status: 'unlinked' }
    }
    return {
      ...base,
      status: 'error',
      error: error instanceof Error ? error.message : String(error)
    }
  }

  if (entry.isSymbolicLink()) {
    if (await symlinkDirectlyTargetsCanonical(targetPath, canonicalPath, platform)) {
      return { ...base, status: 'linked', linkMode: 'symlink' }
    }
    if (await pathsReferToSameFile(targetPath, canonicalPath, platform)) {
      return { ...base, status: 'linked', linkMode: 'canonical' }
    }
    return { ...base, status: 'conflict', conflictPreview: await readPreview(targetPath) }
  }
  if (await pathsReferToSameFile(targetPath, canonicalPath, platform)) {
    return { ...base, status: 'linked', linkMode: 'canonical' }
  }
  if (entry.isDirectory()) {
    return { ...base, status: 'error', error: 'A directory already exists at this path.' }
  }
  if (!entry.isFile()) {
    return { ...base, status: 'error', error: 'Target path is not a regular file.' }
  }

  const record = manifest.copies[spec.id]
  if (record && pathsEqual(record.targetPath, targetPath, platform)) {
    try {
      const targetHash = sha256Buffer(await readFile(targetPath))
      if (isManagedCopyHashMatch(record, targetHash)) {
        return {
          ...base,
          status: canonicalHash !== null && targetHash === canonicalHash ? 'copied' : 'stale-copy',
          linkMode: 'copy'
        }
      }
    } catch (error) {
      return {
        ...base,
        status: 'error',
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  return { ...base, status: 'conflict', conflictPreview: await readPreview(targetPath) }
}
