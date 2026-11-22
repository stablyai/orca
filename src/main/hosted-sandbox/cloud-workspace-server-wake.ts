// Wakes the Orca Cloud workspace behind a saved server and resolves once it can be dialed: an owned
// one through its recipe VM (the same hold a workspace open uses), a paired one through the control
// plane. A server that isn't asleep is left as it is.
import { resolveEnvironment } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  openRecipeVmEnvironment,
  recipeVmOf
} from '../ipc/runtime-environments/managed-orcad/runtime-environment-recipe-vm-wake'
import { cloudPairedSandboxesByEnvironment } from '../cloud-workspaces/cloud-paired-environment-ids'
import { wakePairedSandbox } from '../cloud-workspaces/cloud-paired-wake'

const PAIRED_WAKE_WAIT_MS = 3 * 60_000
const PAIRED_WAKE_POLL_MS = 3_000

type PairedStatus = { status: string; archivedAt: number | null }
type Result<T> = { ok: true; value: T } | { ok: false; error: string }

/** The control plane, as a paired wake needs it. */
export type PairedWakeService = {
  get: (id: string) => Promise<Result<PairedStatus>>
  wake: (id: string) => Promise<Result<void>>
}

const ASLEEP = new Set(['suspending', 'suspended'])

/** Wakes a paired sandbox if it sleeps and waits until the control plane says it runs. */
export async function wakePairedCloudSandbox(
  service: PairedWakeService,
  sandboxId: string,
  wait: { timeoutMs: number; pollMs: number; sleep: (ms: number) => Promise<void> } = {
    timeoutMs: PAIRED_WAKE_WAIT_MS,
    pollMs: PAIRED_WAKE_POLL_MS,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  }
): Promise<void> {
  const read = async (): Promise<PairedStatus> => {
    const result = await service.get(sandboxId)
    if (!result.ok) {
      throw new Error(result.error)
    }
    return result.value
  }
  let current = await read()
  if (current.archivedAt !== null) {
    throw new Error('it is archived; restore it first')
  }
  if (current.status === 'running') {
    return
  }
  if (ASLEEP.has(current.status)) {
    const woken = await wakePairedSandbox(service, sandboxId)
    if (!woken.ok) {
      throw new Error(woken.error)
    }
  }
  for (let waited = 0; current.status !== 'running'; waited += wait.pollMs) {
    if (
      waited >= wait.timeoutMs ||
      ['destroying', 'destroyed', 'failed'].includes(current.status)
    ) {
      throw new Error(`it is ${current.status}`)
    }
    await wait.sleep(wait.pollMs)
    current = await read()
  }
}

export async function wakeCloudWorkspaceServer(
  userDataPath: string,
  environmentId: string
): Promise<void> {
  const environment = await resolveEnvironment(userDataPath, environmentId)
  if (recipeVmOf(userDataPath, environment)) {
    await openRecipeVmEnvironment(userDataPath, environment)
    return
  }
  const sandboxId = cloudPairedSandboxesByEnvironment().get(environmentId)
  if (!sandboxId) {
    return
  }
  const { getCloudWorkspacesService } = await import('../ipc/cloud-workspaces')
  const service = await getCloudWorkspacesService()
  if (!service) {
    throw new Error('Orca Cloud is unavailable')
  }
  await wakePairedCloudSandbox(service, sandboxId)
}
