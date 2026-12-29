import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { readContainerHosts } from '../container-host/container-host-store'
import { pendingVmCheckouts } from './pending-vm-checkouts'

// No window has this id, so no window can replace the list.
const CHECKOUT_LIST_OWNER = -1

/** The sidebar shows the workspace of a container, but not the repo itself a second time. */
export async function hideContainerCheckouts(): Promise<void> {
  const hosts = await readContainerHosts(getAppEnvironment().getPath('userData'))
  pendingVmCheckouts.publish(
    CHECKOUT_LIST_OWNER,
    hosts.flatMap(({ checkout }) => checkout ?? [])
  )
}
