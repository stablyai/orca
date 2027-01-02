import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { mainWindow } from '../../window/app-window-registry'

/** Register SSH before any window so headless serve can list/connect targets (#25886, #8489); later window registration is idempotent. */
export async function registerHeadlessServeSshHandlers(
  store: Store,
  runtime: OrcaRuntimeService
): Promise<void> {
  const { registerSshHandlers } = await import('../../ipc/ssh/ssh')
  await registerSshHandlers(store, () => mainWindow(), runtime)
}
