import { createHash } from 'node:crypto'
import { rethrowFileWriteError } from '../../../filesystem/file-write-error'
import { mkdirSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import {
  observedExistsSync as existsSync,
  readObservedFileSync as readFileSync
} from '../../../filesystem/file-content-observation'
import { dirname, join, resolve } from 'node:path'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import type { HooksConfig } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { resolveHooksJsonWritePath } from '../../../agent-hooks/installation/configuration/hook-config-write-path'
import {
  isPlainObject,
  readHooksJsonWithRaw
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import {
  getImplicitCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import '../../trust/toml/config-toml-trust'
import {
  getExplicitHomeCodexHookSourcePath as getCodexExplicitHomeHookSourcePath,
  normalizeCodexTrustSourcePath as normalizeCodexHookSourcePath
} from '../../trust/identity/codex-trust-identity'

export function getRealHomeHooksJsonPath(): string {
  return join(getSystemCodexHomePath(), 'hooks.json')
}

/** Approve spelled and resolved paths because symlinked homes can use either key. */
export function getRealHomeHookKeySourcePaths(
  hooksJsonPath: string = getRealHomeHooksJsonPath()
): [string, ...string[]] {
  const spelled = normalizeCodexHookSourcePath(hooksJsonPath)
  const resolved = getCodexExplicitHomeHookSourcePath(hooksJsonPath)
  return resolved === spelled ? [spelled] : [spelled, resolved]
}

// Keep the pristine backup separate from writeHooksJson's rolling hooks.json.bak.
function getRealHomeHookStateDir(userDataPath: string): string {
  return join(userDataPath, 'codex-real-home-hooks')
}

export class HooksJsonChangedError extends Error {
  constructor() {
    super('Codex hooks.json changed since Orca read it')
    this.name = 'HooksJsonChangedError'
  }
}

export function readRealHomeHooksFileProblem(): { detail: string; unparsable: boolean } | null {
  const hooksJsonPath = getRealHomeHooksJsonPath()
  const { raw, config, unparsable } = readHooksJsonWithRaw(hooksJsonPath)
  if (raw === null) {
    return null
  }
  return isAddableHooksFile(config)
    ? null
    : {
        detail: `Orca cannot add its hook to ${hooksJsonPath}, so Orca shows no status for ~/.codex`,
        unparsable: unparsable === true
      }
}

// Reject shapes Codex skips so adding Orca hooks cannot clobber unsupported user data.
export function isAddableHooksFile(config: HooksConfig | null): config is HooksConfig {
  return (
    config !== null &&
    Object.keys(config).every((key) => key === 'hooks' || key === 'description') &&
    (config.hooks === undefined ||
      (isPlainObject(config.hooks) && Object.values(config.hooks).every(Array.isArray)))
  )
}

export function assertHooksJsonGeneration(
  hooksJsonPath: string,
  hooksWritePath: string,
  expectedRaw: string | null
): void {
  const currentRaw = existsSync(hooksJsonPath) ? readFileSync(hooksJsonPath, 'utf-8') : null
  if (currentRaw !== expectedRaw || resolveHooksJsonWritePath(hooksJsonPath) !== hooksWritePath) {
    throw new HooksJsonChangedError()
  }
}

async function canonicalHomeKey(homePath: string): Promise<string> {
  let resolved = resolve(homePath)
  try {
    resolved = await realpath(resolved)
  } catch {
    // Non-existent home: fall back to lexical resolution.
  }
  return normalizeRuntimePathForLocalPlatform(resolved, process.platform)
}

export async function resolveRealHomeHooksBackupPath(
  userDataPath: string,
  homePath?: string
): Promise<string> {
  const backupDir = getRealHomeHookStateDir(userDataPath)
  const homeKey = homePath ? await canonicalHomeKey(homePath) : null
  const isNonDefault =
    homeKey !== null && homeKey !== (await canonicalHomeKey(getImplicitCodexHomePath()))
  return join(
    backupDir,
    isNonDefault ? createHash('sha256').update(homeKey).digest('hex') : '',
    'hooks.json.pre-orca'
  )
}

export function backupRealHomeHooksJsonOnce(backupPath: string, previousRaw: string | null): void {
  if (previousRaw === null || existsSync(backupPath)) {
    return
  }
  // Backup failure must prevent real-home mutation and retain the managed lane.
  mkdirSync(dirname(backupPath), { recursive: true })
  try {
    writeFileAtomically(backupPath, previousRaw, { mode: 0o600 })
  } catch (error) {
    rethrowFileWriteError(error, backupPath)
  }
}
