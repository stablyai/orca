import {
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  coreIpcError
} from '#shared/backend/backend-document-ipc'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { persistedStore } from '../../../ssh/application/ssh-application-context'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'

export type BrowserSshTargets = {
  getSshTarget(id: string, signal?: AbortSignal): Promise<SshTarget | null>
  listLocalSshTargetIds(signal?: AbortSignal): Promise<string[]>
}

let backend: BrowserSshTargets | undefined
let lastTargetIds = new Set<string>()

export function setBrowserSshTargets(source: BrowserSshTargets | undefined): void {
  backend = source
  lastTargetIds.clear()
}

export async function browserSshTarget(
  id: string,
  signal?: AbortSignal
): Promise<SshTarget | undefined> {
  if (!backend) {
    return getSshTargetRegistryStore()?.getTarget(id)
  }
  const target = (await backend.getSshTarget(id, signal)) ?? undefined
  if (target) {
    lastTargetIds.add(target.id)
  }
  return target
}

export async function isRegisteredSshTarget(id: string, signal?: AbortSignal): Promise<boolean> {
  try {
    return (await browserSshTarget(id, signal)) !== undefined
  } catch (error) {
    if (!backend || signal?.aborted || !(error instanceof Error)) {
      throw error
    }
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return false
    }
    // Preserve explicit backend failures. Only normalize uncoded transport errors.
    const failure = 'code' in error ? error : coreIpcError(error)
    if (
      failure instanceof Error &&
      'code' in failure &&
      failure.code === BACKEND_RUNTIME_UNAVAILABLE_CODE
    ) {
      return false
    }
    throw error
  }
}

export async function browserSshTargetIds(
  signal?: AbortSignal,
  fallbackToLast = false
): Promise<string[]> {
  if (!backend) {
    return (persistedStore?.getSshTargets() ?? []).map((target) => target.id)
  }
  try {
    lastTargetIds = new Set(await backend.listLocalSshTargetIds(signal))
    return [...lastTargetIds]
  } catch (error) {
    if (!fallbackToLast) {
      throw error
    }
    console.warn('[browser-route] Could not list SSH targets during profile delete:', error)
    return [...lastTargetIds]
  }
}
