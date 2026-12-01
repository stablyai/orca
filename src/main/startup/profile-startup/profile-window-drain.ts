import { getProfileUIWindows } from './profile-ui-windows'
import { prepareRendererForUpdate } from '../../window/renderer-relays/native-unload-coordinator'
import { mainProcessState as state } from '../main-process-state'

/** A full held checkpoint covers debounced changes as well as the window's in-flight session IPCs. */
export async function drainProfileWindows(): Promise<(committed?: boolean) => void> {
  if (state.isQuitting) {
    throw new Error('orca_profile_switch_quitting')
  }
  const releases: ((committed?: boolean) => void)[] = []
  const prepared = new Set<number>()
  const deadline = AbortSignal.timeout(30_000)
  try {
    for (;;) {
      deadline.throwIfAborted()
      const windows = getProfileUIWindows().filter(
        (window) => !window.webContents.isDestroyed() && !prepared.has(window.webContents.id)
      )
      if (windows.length === 0) {
        break
      }
      // Each renderer joins its own durability receipt; a sibling's flush cannot stand in for it.
      for (const window of windows) {
        deadline.throwIfAborted()
        const release = await prepareRendererForUpdate(
          window.webContents,
          'profile-switch',
          deadline
        )
        if (release === null) {
          throw new Error('orca_profile_window_checkpoint_failed')
        }
        if (release) {
          releases.push(release)
        }
        prepared.add(window.webContents.id)
        deadline.throwIfAborted()
      }
    }
  } catch (error) {
    for (const release of releases) {
      release()
    }
    throw error
  }
  return (committed = false) => {
    for (const release of releases) {
      release(committed)
    }
  }
}
