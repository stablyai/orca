import type { AgentHookInstallFailureKind } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'

export type HookConfigFailure = { failureKind?: AgentHookInstallFailureKind; configPath: string }

const failedWrites = new WeakMap<Error, HookConfigFailure>()

function isHookConfigPermissionError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EROFS')
  )
}

export function getHookConfigReadFailureKind(
  error: unknown
): AgentHookInstallFailureKind | undefined {
  return isHookConfigPermissionError(error) ? 'write' : getHookConfigFailure(error)?.failureKind
}

export function recordHookConfigWriteFailure(configPath: string, error: unknown): never {
  if (error instanceof Error) {
    if (error instanceof ConcurrentFileEditError) {
      failedWrites.set(error, { configPath, failureKind: 'race' })
    } else if (isHookConfigPermissionError(error)) {
      failedWrites.set(error, { configPath, failureKind: 'write' })
    }
  }
  throw error
}

export function getHookConfigFailure(error: unknown): HookConfigFailure | undefined {
  return error instanceof Error
    ? (failedWrites.get(error) ??
        (error instanceof ConcurrentFileEditError
          ? { configPath: error.filePath, failureKind: 'race' }
          : undefined))
    : undefined
}
