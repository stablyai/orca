import { getDaemonRuntimeDirPath } from '../../daemon/launch/daemon-launch-paths'
import type { Store } from '../../persistence/loading-store/store'
import {
  macTerminalHostOwnIdentityEnabled,
  saveMacTerminalHostIdentityChoice
} from '../../pty/rust-pty-host/mac-terminal-host-identity'

/** Keeps the daemon's copy of the setting current. Resolves once the value at launch is saved. */
export function followMacTerminalHostIdentitySetting(
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'> | null
): Promise<void> {
  if (process.platform !== 'darwin' || !store) {
    return Promise.resolve()
  }
  // Chained so a quick on-then-off cannot finish out of order.
  let saved = Promise.resolve()
  const save = (): Promise<void> => {
    saved = saved
      .then(() =>
        saveMacTerminalHostIdentityChoice(
          getDaemonRuntimeDirPath(),
          macTerminalHostOwnIdentityEnabled(store.getSettings())
        )
      )
      .catch((error) => console.warn('[daemon] Could not save the terminal host choice:', error))
    return saved
  }
  store.onSettingsChanged((updates) => {
    if ('experimentalMacTerminalHostIdentity' in updates) {
      void save()
    }
  })
  return save()
}
