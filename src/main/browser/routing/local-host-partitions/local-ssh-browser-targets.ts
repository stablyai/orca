import { backendRoleMessages } from '#shared/backend/backend-service-constants'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { persistedStore } from '../../../ssh/application/ssh-application-context'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'

export type BrowserSshTargets = {
  getSshTarget(id: string, signal?: AbortSignal): Promise<SshTarget | null>
  listLocalSshTargetIds(signal?: AbortSignal): Promise<string[]>
}

let backend: BrowserSshTargets | undefined
let lastTargetIds = new Set<string>()
export const setBrowserSshTargets = (source?: BrowserSshTargets): void => (
  (backend = source),
  lastTargetIds.clear()
)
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
const isNoBackendAnswer = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'AbortError' ||
    error.name === 'TimeoutError' ||
    (!('code' in error) &&
      [
        ...Object.values(backendRoleMessages('runtime')),
        'Orca disconnected. Try again after it reconnects.'
      ].includes(error.message)))
export async function isRegisteredSshTarget(id: string, signal?: AbortSignal): Promise<boolean> {
  try {
    return (await browserSshTarget(id, signal)) !== undefined
  } catch (error) {
    if (backend && !signal?.aborted && isNoBackendAnswer(error)) {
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
