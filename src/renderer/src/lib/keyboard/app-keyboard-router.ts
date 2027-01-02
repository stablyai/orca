// Install before React so app owners run in registration order ahead of pane capture listeners, independent of effect order (STA-11205).

type AppKeyEventType = 'keydown' | 'keyup'
type AppKeyListener = (event: KeyboardEvent) => void
type Registration = { listener: AppKeyListener; active: boolean }

const registrations: Record<AppKeyEventType, Registration[]> = { keydown: [], keyup: [] }
let installedOn: Window | null = null

/** The code editor and the terminal act on a key even when its default is prevented. */
const IGNORES_PREVENTED_KEYS = '.monaco-editor, .xterm'
let takenKeyCode: string | null = null

/** A key an app owner took, held or not, must not also edit the file or reach the program under focus. */
function endTakenKey(event: KeyboardEvent): void {
  // A held key can become a shortcut when a modifier joins it, so an owner can take a repeat too.
  if (!event.repeat || event.defaultPrevented) {
    takenKeyCode = event.defaultPrevented ? event.code : null
  }
  if (
    event.code === takenKeyCode &&
    event.target instanceof Element &&
    event.target.closest(IGNORES_PREVENTED_KEYS)
  ) {
    event.preventDefault()
    event.stopPropagation()
  }
}

function dispatch(type: AppKeyEventType, event: KeyboardEvent): void {
  // Why: like native listeners, owners added during a dispatch first see the next event.
  const snapshot = registrations[type].slice()
  let stoppedImmediately = false
  const originalStop = event.stopImmediatePropagation
  // Only stopImmediatePropagation ends the app stage; plain stopPropagation preserves other window owners like native listeners.
  event.stopImmediatePropagation = () => {
    stoppedImmediately = true
    originalStop.call(event)
  }
  try {
    for (const registration of snapshot) {
      if (stoppedImmediately) {
        break
      }
      if (!registration.active) {
        continue
      }
      try {
        registration.listener(event)
      } catch (error) {
        // Why: a throwing owner must not cost the rest their shortcuts, as with native listeners.
        reportError(error)
      }
    }
  } finally {
    event.stopImmediatePropagation = originalStop
  }
  if (type === 'keydown') {
    endTakenKey(event)
  }
}

const onKeyDown = (event: KeyboardEvent): void => dispatch('keydown', event)
const onKeyUp = (event: KeyboardEvent): void => dispatch('keyup', event)

/** Call before React renders so the router's window listeners precede every pane's. */
export function installAppKeyboardRouter(target: Window = window): void {
  if (installedOn === target) {
    return
  }
  installedOn?.removeEventListener('keydown', onKeyDown, { capture: true })
  installedOn?.removeEventListener('keyup', onKeyUp, { capture: true })
  target.addEventListener('keydown', onKeyDown, { capture: true })
  target.addEventListener('keyup', onKeyUp, { capture: true })
  installedOn = target
}

/** Runs a key that reached Orca outside this window (a focused page) through every app owner. */
export function replayAppKeyDown(event: KeyboardEvent): void {
  dispatch('keydown', event)
}

/** `first` runs the owner ahead of every other one, for a key that must win wherever focus is. */
export function addAppKeyListener(
  type: AppKeyEventType,
  listener: AppKeyListener,
  options: { first?: boolean } = {}
): void {
  installAppKeyboardRouter(installedOn ?? window)
  const list = registrations[type]
  if (list.some((registration) => registration.active && registration.listener === listener)) {
    return
  }
  if (options.first) {
    list.unshift({ listener, active: true })
  } else {
    list.push({ listener, active: true })
  }
}

export function removeAppKeyListener(type: AppKeyEventType, listener: AppKeyListener): void {
  const list = registrations[type]
  const index = list.findIndex(
    (registration) => registration.active && registration.listener === listener
  )
  if (index === -1) {
    return
  }
  list[index].active = false
  list.splice(index, 1)
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    installedOn?.removeEventListener('keydown', onKeyDown, { capture: true })
    installedOn?.removeEventListener('keyup', onKeyUp, { capture: true })
    installedOn = null
  })
}
