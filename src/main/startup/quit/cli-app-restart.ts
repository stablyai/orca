import { setDesktopAppRestarter } from '../../window/activation/desktop-app-restart'
import { mainProcessState as state } from '../main-process-state'

export function installDesktopAppRestarter(): void {
  setDesktopAppRestarter(async () => {
    // A serve process is restarted by its supervisor or service, not by relaunching itself.
    if (state.isServeMode) {
      return { restarting: false, reason: 'serve' }
    }
    const { quitForRegisteredRelaunch, relaunchApp } = await import('./app-relaunch')
    relaunchApp('cli-restart')
    // Not awaited: the CLI must get its reply before quit tears the runtime down.
    void quitForRegisteredRelaunch()
    return { restarting: true }
  })
}
