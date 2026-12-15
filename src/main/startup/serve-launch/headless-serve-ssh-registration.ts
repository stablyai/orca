import type { Store } from '../../persistence/loading-store/store'
import type { TopoRuntimeService } from '../../runtime/topo-runtime'
import { registerSshHandlers } from '../../ipc/ssh/ssh'
import { mainWindow } from '../../window/app-window-registry'

/** Register SSH before any window so headless serve can list/connect targets (#25886, #8489); later window registration is idempotent. */
export async function registerHeadlessServeSshHandlers(
  store: Store,
  runtime: TopoRuntimeService
): Promise<void> {
  await registerSshHandlers(store, () => mainWindow(), runtime)
}
