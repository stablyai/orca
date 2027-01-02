import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { persistedStore } from '../../../ssh/application/ssh-application-context'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'

export type BrowserSshTargets = {
  getSshTarget(id: string, signal?: AbortSignal): Promise<SshTarget | null>
  listLocalSshTargetIds(signal?: AbortSignal): Promise<string[]>
}

let backend: BrowserSshTargets | undefined

export function setBrowserSshTargets(source: BrowserSshTargets | undefined): void {
  backend = source
}

export async function browserSshTarget(
  id: string,
  signal?: AbortSignal
): Promise<SshTarget | undefined> {
  return backend
    ? ((await backend.getSshTarget(id, signal)) ?? undefined)
    : getSshTargetRegistryStore()?.getTarget(id)
}

export async function isRegisteredSshTarget(id: string, signal?: AbortSignal): Promise<boolean> {
  return (await browserSshTarget(id, signal)) !== undefined
}

export async function browserSshTargetIds(signal?: AbortSignal): Promise<string[]> {
  return backend
    ? backend.listLocalSshTargetIds(signal)
    : (persistedStore?.getSshTargets() ?? []).map((target) => target.id)
}
