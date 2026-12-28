import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'

export type BrowserSshTargets = {
  getSshTarget(id: string): Promise<SshTarget | null>
  listLocalSshTargetIds(): Promise<string[]>
}

let backend: BrowserSshTargets | undefined

export function setBrowserSshTargets(source: BrowserSshTargets | undefined): void {
  backend = source
}

export async function browserSshTarget(id: string): Promise<SshTarget | undefined> {
  return backend
    ? ((await backend.getSshTarget(id)) ?? undefined)
    : getSshTargetRegistryStore()?.getTarget(id)
}

export async function isRegisteredSshTarget(id: string): Promise<boolean> {
  return (await browserSshTarget(id)) !== undefined
}

export async function browserSshTargetIds(): Promise<string[]> {
  return backend
    ? backend.listLocalSshTargetIds()
    : (getSshTargetRegistryStore()?.listTargets() ?? []).map((target) => target.id)
}
