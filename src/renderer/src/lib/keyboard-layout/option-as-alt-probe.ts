/** Probe at boot, native input-source changes and focus (browser Keyboard API lacks usable change events). Native identity protects US-shaped composition layouts; missing identity stays conservative on macOS (#1205), with browser fingerprints elsewhere. */
import {
  detectOptionAsAltFromLayoutMap,
  type DetectedLayoutCategory,
  type LayoutMapLike
} from './detect-option-as-alt'
import { classifyInputSourceId } from './input-source-id'
import { readSnapshot, subscribeLayoutRefresh, type ReadSnapshot } from './keyboard-layout-refresh'
import type { KeyboardLayoutChangeEvent } from '../../../../shared/keybindings/keyboard-layout-events'

type NavigatorWithKeyboard = Navigator & {
  keyboard?: {
    getLayoutMap: () => Promise<LayoutMapLike>
  }
}

type Listener = (category: DetectedLayoutCategory) => void

type InputSourceIdReader = () => Promise<string | null>
type KeyboardLayoutChangeSubscriber = (
  callback: (event?: KeyboardLayoutChangeEvent) => void
) => () => void

export type OptionAsAltProbe = {
  /** Start unknown until the first probe settles; notify on category changes. */
  getCurrent: () => DetectedLayoutCategory
  subscribe: (listener: Listener) => () => void
  refresh: () => Promise<void>
  dispose: () => void
}

type CreateProbeOptions = {
  /** Inject native source identity for tests; defaults to the preload reader when available. */
  readInputSourceId?: InputSourceIdReader
  subscribeKeyboardLayoutChanged?: KeyboardLayoutChangeSubscriber
}

async function defaultInputSourceIdReader(win: Window, read: ReadSnapshot): Promise<string | null> {
  try {
    const snapshot = await read()
    if (snapshot?.inputSourceId) {
      return snapshot.inputSourceId
    }
  } catch {
    // Fall through to the preference-backed reader.
  }
  return win.api?.app?.getKeyboardInputSourceId?.() ?? null
}

export function createOptionAsAltProbe(
  win: Window = window,
  options: CreateProbeOptions = {}
): OptionAsAltProbe {
  let current: DetectedLayoutCategory = 'unknown'
  const listeners = new Set<Listener>()
  let disposed = false
  let probeGeneration = 0
  let layoutChangeGeneration = 0
  let layoutRefreshBlocked = false
  const isMac = win.navigator.userAgent.includes('Mac')
  const readInitialSnapshot = (): ReturnType<ReadSnapshot> => readSnapshot(win)

  const notify = (next: DetectedLayoutCategory): void => {
    if (next === current) {
      return
    }
    current = next
    for (const listener of listeners) {
      try {
        listener(next)
      } catch (err) {
        console.error('[option-as-alt-probe] listener threw:', err)
      }
    }
  }

  const probe = async (read: ReadSnapshot = readInitialSnapshot): Promise<void> => {
    if (disposed || layoutRefreshBlocked) {
      return
    }
    const generation = ++probeGeneration
    const nav = win.navigator as NavigatorWithKeyboard
    const keyboard = nav?.keyboard

    // Read current-source identity before trusting a potentially IME-backed base layer.
    let inputSourceId: string | null = null
    try {
      inputSourceId = options.readInputSourceId
        ? await options.readInputSourceId()
        : await defaultInputSourceIdReader(win, read)
    } catch {
      // Missing identity stays conservative on macOS.
      inputSourceId = null
    }

    if (disposed || generation !== probeGeneration) {
      return
    }

    // Native input-source identity distinguishes composition layouts with a US-shaped base layer.
    const override = classifyInputSourceId(inputSourceId)
    if (override === 'meta') {
      notify('us')
      return
    }
    if (override === 'compose') {
      notify('non-us')
      return
    }
    if (isMac) {
      notify('unknown')
      return
    }

    if (!keyboard?.getLayoutMap) {
      // Missing browser Keyboard API keeps unknown/composition-safe defaults.
      notify('unknown')
      return
    }
    try {
      const map = await keyboard.getLayoutMap()
      if (disposed || generation !== probeGeneration) {
        return
      }
      notify(detectOptionAsAltFromLayoutMap(map))
    } catch (err) {
      // Log transient layout-map rejection once and retain the last good value to avoid changing behavior mid-session.
      console.warn('[option-as-alt-probe] getLayoutMap rejected:', err)
    }
  }

  const onKeyboardLayoutChanged = (read: ReadSnapshot, event?: KeyboardLayoutChangeEvent): void => {
    if (event && event.generation < layoutChangeGeneration) {
      return
    }
    notify('unknown')
    if (event?.phase === 'invalidated') {
      layoutChangeGeneration = event.generation
      layoutRefreshBlocked = true
      ++probeGeneration
      return
    }
    if (event) {
      layoutChangeGeneration = event.generation
    }
    layoutRefreshBlocked = false
    void probe(read)
  }

  const unsubscribeRefresh = subscribeLayoutRefresh(win, (read, event) => {
    if (!event) {
      void probe(read)
    } else if (!options.subscribeKeyboardLayoutChanged) {
      onKeyboardLayoutChanged(read, event)
    }
  })
  const unsubscribeKeyboardLayoutChanged = options.subscribeKeyboardLayoutChanged?.((event) =>
    onKeyboardLayoutChanged(readInitialSnapshot, event)
  )

  void probe()

  return {
    getCurrent: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    refresh: () => probe(),
    dispose: () => {
      disposed = true
      unsubscribeRefresh()
      unsubscribeKeyboardLayoutChanged?.()
      listeners.clear()
    }
  }
}

/** Create lazily so importing in windowless test environments has no side effects. */
let _singleton: OptionAsAltProbe | null = null

export function getOptionAsAltProbe(): OptionAsAltProbe {
  if (!_singleton) {
    _singleton = createOptionAsAltProbe()
  }
  return _singleton
}
