import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { writeHooksJsonAsync } from '../../../agent-hooks/installation/configuration/hooks-json-write-async'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import { join } from 'node:path'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { HooksConfig } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import {
  isPlainObject,
  readHooksJsonWithRawAsync
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import '../../trust/toml/config-toml-trust'
import {
  getExplicitHomeCodexHookSourcePathAsync,
  normalizeCodexTrustSourcePath as normalizeCodexHookSourcePath
} from '../../trust/identity/codex-trust-identity'

export function getRealHomeHooksJsonPath(): string {
  return join(getSystemCodexHomePath(), 'hooks.json')
}

export async function getRealHomeHookKeySourcePathsAsync(
  hooksJsonPath: string
): Promise<[string, ...string[]]> {
  const spelled = normalizeCodexHookSourcePath(hooksJsonPath)
  const resolved = await getExplicitHomeCodexHookSourcePathAsync(hooksJsonPath)
  return spelled === resolved ? [spelled] : [spelled, resolved]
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

export async function readRealHomeHooksFileProblem(): Promise<Pick<
  AgentHookInstallStatus,
  'detail' | 'failureKind'
> | null> {
  const hooksJsonPath = getRealHomeHooksJsonPath()
  const { raw, config, failureKind } = await readHooksJsonWithRawAsync(hooksJsonPath)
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

export async function writeRealHomeHooksJson(
  hooksPath: string,
  config: HooksConfig,
  expectedRaw: string | null,
  expectedWritePath: string
): Promise<void> {
  try {
    await writeHooksJsonAsync(hooksPath, config, { expectedRaw, expectedWritePath })
  } catch (error) {
    if (error instanceof ConcurrentFileEditError) {
      throw new HooksJsonChangedError()
    }
    throw error
  }
}

export async function backupRealHomeHooksJsonOnce(
  userDataPath: string,
  previousRaw: string | null
): Promise<void> {
  if (previousRaw === null) {
    return
  }
  const backupDir = getRealHomeHookStateDir(userDataPath)
  const backup = join(backupDir, 'hooks.json.pre-orca')
  try {
    await lstat(backup)
    return
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  await mkdir(backupDir, { recursive: true })
  const staged = join(backupDir, `${randomUUID()}.tmp`)
  try {
    await writeFile(staged, previousRaw, { flag: 'wx', mode: 0o600 })
    // Publish whole bytes without replacing another process's pristine copy.
    await link(staged, backup)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      throw error
    }
  } finally {
    await rm(staged, { force: true }).catch(() => undefined)
  }
}
