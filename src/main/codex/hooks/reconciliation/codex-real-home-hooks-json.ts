import { mkdirSync } from 'node:fs'
import {
  observedExistsSync as existsSync,
  readObservedFileSync as readFileSync
} from '../../../filesystem/file-content-observation'
import { join } from 'node:path'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import type { HooksConfig } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { resolveHooksJsonWritePath } from '../../../agent-hooks/installation/configuration/hook-config-write-path'
import {
  isPlainObject,
  readHooksJsonWithRaw
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import '../../trust/toml/config-toml-trust'
import {
  getExplicitHomeCodexHookSourcePath as getCodexExplicitHomeHookSourcePath,
  getExplicitHomeCodexHookSourcePathAsync as getCodexExplicitHomeHookSourcePathAsync,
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

export async function getRealHomeHookKeySourcePathsAsync(
  hooksJsonPath: string = getRealHomeHooksJsonPath()
): Promise<[string, ...string[]]> {
  const spelled = normalizeCodexHookSourcePath(hooksJsonPath)
  const resolved = await getCodexExplicitHomeHookSourcePathAsync(hooksJsonPath)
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

export function readRealHomeHooksFileProblem(): Pick<
  AgentHookInstallStatus,
  'detail' | 'failureKind'
> | null {
  const hooksJsonPath = getRealHomeHooksJsonPath()
  const { raw, config, failureKind } = readHooksJsonWithRaw(hooksJsonPath)
  if (raw === null && !failureKind) {
    return null
  }
  return isAddableHooksFile(config)
    ? null
    : {
        detail: `Orca cannot add its hook to ${hooksJsonPath}, so Orca shows no status for ~/.codex`,
        failureKind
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

export function backupRealHomeHooksJsonOnce(
  userDataPath: string,
  previousRaw: string | null
): void {
  if (previousRaw === null) {
    return
  }
  const backupDir = getRealHomeHookStateDir(userDataPath)
  const backupPath = join(backupDir, 'hooks.json.pre-orca')
  if (existsSync(backupPath)) {
    return
  }
  // Backup failure must prevent real-home mutation and retain the managed lane.
  mkdirSync(backupDir, { recursive: true })
  writeFileAtomically(backupPath, previousRaw, { mode: 0o600 })
}
