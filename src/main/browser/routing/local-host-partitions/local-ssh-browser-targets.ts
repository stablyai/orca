import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { persistedStore } from '../../../ssh/application/ssh-application-context'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'

export type BrowserSshTargets = {
  getSshTarget(id: string, signal?: AbortSignal): Promise<SshTarget | null>
  listLocalSshTargetIds(signal?: AbortSignal): Promise<string[]>
}

let backend: BrowserSshTargets | undefined
let lastTargetIds: string[] = []

export function setBrowserSshTargets(source: BrowserSshTargets | undefined): void {
  backend = source
  lastTargetIds = []
}

export async function browserSshTarget(
  id: string,
  signal?: AbortSignal
): Promise<SshTarget | undefined> {
  if (!backend) {
    return getSshTargetRegistryStore()?.getTarget(id)
  }
  const target = (await backend.getSshTarget(id, signal)) ?? undefined
  if (target && !lastTargetIds.includes(target.id)) {
    lastTargetIds.push(target.id)
  }
  return target
}

export async function isRegisteredSshTarget(id: string, signal?: AbortSignal): Promise<boolean> {
  return (await browserSshTarget(id, signal)) !== undefined
}

export async function browserSshTargetIds(
  signal?: AbortSignal,
  fallbackToLast = false
): Promise<string[]> {
  if (!backend) {
    return (persistedStore?.getSshTargets() ?? []).map((target) => target.id)
  }
  try {
    const ids = await backend.listLocalSshTargetIds(signal)
    return (lastTargetIds = [...ids])
  } catch (error) {
    if (!fallbackToLast) {
      throw error
    }
    console.warn('[browser-route] Could not list SSH targets during profile delete:', error)
    return [...lastTargetIds]
  }
}
