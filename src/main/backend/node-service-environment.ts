import { join } from 'node:path'
import type { AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { BackendBootstrap } from '../../shared/backend/backend-service-contract'
import { resolveOrcadPath } from '../orcad/host-runtime/orcad-app-paths'

export function createDesktopBackendEnvironment(config: BackendBootstrap) {
  return createNodeServiceEnvironment({
    getPath(name) {
      if (name === 'userData') {
        return config.paths.userData
      }
      if (name === 'logs') {
        return join(config.paths.userData, 'logs')
      }
      return resolveOrcadPath(name)
    },
    getAppPath: () => config.appPath,
    getVersion: () => config.build,
    isPackaged: () => config.isPackaged,
    getPreferredSystemLanguages: () => config.preferredSystemLanguages ?? [],
    isAppReady: () => true
  })
}

export function createNodeServiceEnvironment(
  host: Pick<
    AppEnvironment,
    | 'getPath'
    | 'getAppPath'
    | 'getVersion'
    | 'isPackaged'
    | 'getCliLauncherPath'
    | 'getPreferredSystemLanguages'
    | 'isAppReady'
  >
): {
  environment: AppEnvironment
  runQuitHandlers(): void
} {
  const quitHandlers: (() => void)[] = []
  return {
    environment: {
      ...host,
      onWillQuit: (handler) => quitHandlers.push(handler),
      exit: (code = 0) => process.exit(code),
      getAppMetrics: () => []
    },
    runQuitHandlers() {
      const errors: unknown[] = []
      for (const handler of quitHandlers.splice(0)) {
        try {
          handler()
        } catch (error) {
          errors.push(error)
        }
      }
      if (errors.length) {
        throw new AggregateError(errors, 'backend_service_quit_handlers_failed')
      }
    }
  }
}
