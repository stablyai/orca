import type { BackgroundRunAwakeHold } from './background-run-awake-hold'

/** Each core numbers its transitions so a late start cannot undo a release. */
export function createBackendBackgroundRunHold(acquire: BackgroundRunAwakeHold) {
  let sequence = 0
  let requested = false
  let blocked = false
  let release: (() => void) | undefined
  const sync = (): void => {
    if (requested && !blocked) {
      release ??= acquire()
    } else {
      release?.()
      release = undefined
    }
  }
  return {
    update(next: number, held: boolean) {
      if (next > sequence) {
        sequence = next
        requested = held
        sync()
      }
    },
    setBlocked(value: boolean) {
      blocked = value
      sync()
    },
    disconnect() {
      sequence = 0
      requested = false
      sync()
    }
  }
}
