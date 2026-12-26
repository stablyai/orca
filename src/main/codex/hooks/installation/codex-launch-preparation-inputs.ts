import { lstat, readlink, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { getGuardedOperationHeldPath } from '../../../filesystem/atomic-file-publication'
import {
  digestFileContent,
  observeFileDigest,
  observeResolvedFilePath,
  type ObservedFileContent
} from '../../../filesystem/file-content-observation'
import { MAX_AGENT_STATE_FILE_BYTES } from '../../configuration/agent-state-file-reader'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { getCodexSettingsBaselinePath } from '../../configuration/settings/config-settings-baseline'
import { getProvenancePath } from '../../trust/hooks/hook-trust-promotion'
import { normalizeCodexTrustSourcePath } from '../../trust/identity/codex-trust-identity'
import { getManagedScriptPath } from '../definitions/codex-hook-definition'
import { getLegacyCodexProfileTomlPath } from '../reconciliation/codex-hook-legacy-cleanup'

export type CodexLaunchPreparationInputs = {
  digest: string
  mirror?: CodexLaunchPreparationInputs
  files: ObservedFileContent[]
  paths: Map<string, string>
}

/** What the pass reads: only an install depends on Orca's hook script. */
export type CodexLaunchPreparationScope = 'install' | 'refresh' | 'mirror'

/** Unknown inputs only prevent reuse; preparation retains its existing error/retry behavior. */
export async function readCodexLaunchPreparationInputs(
  runtimeHomePath: string,
  scope: CodexLaunchPreparationScope,
  isStillValid: () => boolean = () => true
): Promise<CodexLaunchPreparationInputs | null> {
  try {
    const systemHome = getSystemCodexHomePath()
    const homes = [...new Set([runtimeHomePath, systemHome])]
    const files: ObservedFileContent[] = []
    const paths = new Map<string, string>()
    const facts: unknown[] = []
    const resolvedHomes = new Map<string, string>()
    let systemTomlPath: string | undefined
    const recordPath = (kind: string, input: string, output: string): void => {
      paths.set(`${kind}\0${input}`, output)
      observeResolvedFilePath(kind, input, output)
    }
    const snapshotTrackedFile = async (
      home: string,
      leaf: 'config.toml' | 'hooks.json'
    ): Promise<boolean> => {
      if (!isStillValid()) {
        return false
      }
      const filePath = join(home, leaf)
      const snapshot = await snapshotFile(filePath, facts)
      files.push(snapshot.observation)
      if (home === systemHome && leaf === 'config.toml') {
        systemTomlPath = snapshot.realPath
      }
      if (!isStillValid()) {
        return false
      }
      const writePath = snapshot.writePath
      recordPath(leaf === 'hooks.json' ? 'hooks-write' : 'toml-write', filePath, writePath)
      facts.push([`${writePath}.bak`, await entryType(`${writePath}.bak`)])
      const held = getGuardedOperationHeldPath(filePath)
      if ((await entryType(held)) !== 'absent') {
        return false
      }
      files.push({ digest: null, aliases: [held] })
      observeFileDigest(held, null)
      if (leaf === 'hooks.json') {
        recordPath(
          'trust-source',
          filePath,
          normalizeCodexTrustSourcePath(join(resolvedHomes.get(home)!, 'hooks.json'))
        )
      }
      return true
    }
    for (const home of homes) {
      if (!isStillValid()) {
        return null
      }
      const resolvedHome = await resolveHome(home)
      resolvedHomes.set(home, resolvedHome)
      facts.push([home, resolvedHome])
      recordPath('marketplace-home', home, resolvedHome)
      recordPath('daemon-home', home, resolvedHome)
      if (!(await snapshotTrackedFile(home, 'config.toml'))) {
        return null
      }
    }
    const systemToml = join(systemHome, 'config.toml')
    if (systemTomlPath === undefined || !isStillValid()) {
      return null
    }
    recordPath('promotion-write', systemToml, systemTomlPath)
    const baseline = await snapshotFile(getCodexSettingsBaselinePath(runtimeHomePath), facts)
    files.push(baseline.observation)
    const mirrorDigest = digestFileContent(JSON.stringify([...facts, [...paths], files]))
    if (!isStillValid()) {
      return null
    }
    const mirror: CodexLaunchPreparationInputs = {
      digest: mirrorDigest,
      files: [...files],
      paths: new Map(paths)
    }
    if (scope === 'mirror') {
      return mirror
    }
    try {
      for (const home of homes) {
        if (!(await snapshotTrackedFile(home, 'hooks.json'))) {
          return scope === 'refresh' && isStillValid()
            ? { digest: '', mirror, files: mirror.files, paths: mirror.paths }
            : null
        }
      }
      let scriptMode: number | null = null
      let legacyWritePath: string | null = null
      for (const filePath of [
        getProvenancePath(runtimeHomePath),
        getLegacyCodexProfileTomlPath(),
        ...(scope === 'install' ? [getManagedScriptPath()] : [])
      ]) {
        if (!isStillValid()) {
          return null
        }
        const snapshot = await snapshotFile(filePath, facts)
        files.push(snapshot.observation)
        if (filePath === getManagedScriptPath()) {
          scriptMode = snapshot.mode
        }
        if (filePath === getLegacyCodexProfileTomlPath()) {
          legacyWritePath = snapshot.writePath
        }
      }
      if (!isStillValid()) {
        return null
      }
      // A mode repair is not a fixed point, even if another writer undoes chmod before the final read.
      if ((scope === 'install' && scriptMode === null) || legacyWritePath === null) {
        return null
      }
      if (scope === 'install' && process.platform !== 'win32' && scriptMode !== 0o755) {
        return null
      }
      facts.push(['script-mode', process.platform === 'win32' ? null : scriptMode])
      const legacyPath = getLegacyCodexProfileTomlPath()
      recordPath('toml-write', legacyPath, legacyWritePath)
      facts.push([`${legacyWritePath}.bak`, await entryType(`${legacyWritePath}.bak`)])
      facts.push([...paths], files)
      if (!isStillValid()) {
        return null
      }
      return { digest: digestFileContent(JSON.stringify(facts)), mirror, files, paths }
    } catch {
      return scope === 'refresh' && isStillValid()
        ? { digest: '', mirror, files: mirror.files, paths: mirror.paths }
        : null
    }
  } catch {
    return null
  }
}

async function resolveHome(home: string): Promise<string> {
  try {
    return await realpath(home)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    // The production marketplace/daemon resolvers keep the spelling of an absent home.
    return home
  }
}

async function entryType(filePath: string): Promise<string> {
  try {
    const stats = await lstat(filePath)
    if (stats.isSymbolicLink()) {
      return `symlink:${await readlink(filePath)}`
    }
    return stats.isFile() ? 'file' : stats.isDirectory() ? 'directory' : 'other'
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return 'absent'
  }
}

async function snapshotFile(
  filePath: string,
  facts: unknown[]
): Promise<{
  observation: ObservedFileContent
  realPath: string
  writePath: string
  mode: number | null
}> {
  const kind = await entryType(filePath)
  let realPath: string
  let digest: string | null
  let mode: number | null = null
  if (kind === 'absent') {
    // Resolve an absent leaf through its actual parent; unknown/missing ancestors decline reuse.
    realPath = join(await realpath(dirname(filePath)), basename(filePath))
    digest = null
  } else {
    const stats = await stat(filePath)
    // A shared inode lets a write at an unobserved alias affect another input.
    if (!stats.isFile() || stats.nlink !== 1) {
      throw new Error('Nonexclusive preparation input')
    }
    mode = stats.mode & 0o777
    facts.push([filePath, mode])
    realPath = await realpath(filePath)
    const opened = await readNodeFileWithinLimit(filePath, MAX_AGENT_STATE_FILE_BYTES, {
      regularFileOnly: true
    })
    if (
      opened.stats.nlink !== 1 ||
      opened.stats.dev !== stats.dev ||
      opened.stats.ino !== stats.ino ||
      opened.stats.mode !== stats.mode
    ) {
      throw new Error('Preparation input changed while opening')
    }
    digest = digestFileContent(opened.buffer)
  }
  facts.push([filePath, kind, realPath, digest])
  observeFileDigest(filePath, digest)
  return {
    observation: { digest, aliases: [...new Set([filePath, realPath])] },
    // Absent leaves report their parent-resolved path, matching where promotion would create them.
    realPath,
    writePath: kind.startsWith('symlink:') ? realPath : filePath,
    mode
  }
}
