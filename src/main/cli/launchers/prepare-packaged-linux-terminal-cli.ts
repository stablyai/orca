import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { ensureLinuxTerminalOrcaCliShimDir } from './linux-terminal-orca-cli-shim'

export function preparePackagedLinuxTerminalCli(): void {
  if (process.platform !== 'linux') {
    return
  }
  const environment = getAppEnvironment()
  if (environment.isPackaged()) {
    ensureLinuxTerminalOrcaCliShimDir({ userDataPath: environment.getPath('userData') })
  }
}
