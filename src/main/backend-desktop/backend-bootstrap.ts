import { app, type MessagePortMain, type UtilityProcess } from 'electron'
import { readDesktopOwnerIdentity } from '../backend/backend-desktop-owner-watch'
import {
  backendBootstrapRequirements,
  type BackendBootstrap,
  type BackendSupervisorRole
} from '../../shared/backend/backend-service-contract'
import { ORCA_DESKTOP_CORE_OWNER_IS_BACKEND } from '../../shared/backend/desktop-core-owner-switch'

export let capturedBootstrap: BackendBootstrap | undefined

/** Capture at the same pre-name-change phase as the former usage path initializers. */
export function captureBackendBootstrap(): void {
  const role: BackendSupervisorRole = ORCA_DESKTOP_CORE_OWNER_IS_BACKEND ? 'runtime' : 'usage'
  const { services, requiredCapabilities } = backendBootstrapRequirements(role)
  capturedBootstrap = {
    protocol: 1,
    requiredCapabilities,
    services,
    build: app.getVersion(),
    paths: {
      userData: app.getPath('userData')
    },
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged
  }
}

/** Carries main's identity, so the backend can tell main's death from a reused pid. */
export function sendBackendBootstrap(
  child: UtilityProcess,
  port: MessagePortMain,
  isCurrent: () => boolean,
  role?: BackendSupervisorRole
): void {
  void readDesktopOwnerIdentity().then((desktopOwner) => {
    if (!isCurrent()) {
      port.close()
      return
    }
    const requirements = role ? backendBootstrapRequirements(role) : undefined
    child.postMessage(
      {
        type: 'bootstrap',
        config: capturedBootstrap && {
          ...capturedBootstrap,
          ...requirements,
          desktopOwner
        }
      },
      [port]
    )
  })
}
