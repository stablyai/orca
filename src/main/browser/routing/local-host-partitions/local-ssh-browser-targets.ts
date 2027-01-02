import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'

export type BrowserSshTargets = {
  getSshTarget(id: string, signal?: AbortSignal): Promise<SshTarget | null>
}

let backend: BrowserSshTargets | undefined

export function setBrowserSshTargets(source: BrowserSshTargets | undefined): void {
  backend = source
}

export async function browserSshTarget(
  id: string,
  signal?: AbortSignal
): Promise<SshTarget | undefined> {
  if (!backend) {
    return getSshTargetRegistryStore()?.getTarget(id)
  }
  return (await backend.getSshTarget(id, signal)) ?? undefined
}
