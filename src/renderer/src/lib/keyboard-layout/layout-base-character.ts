/** Kitty CSI-u needs current-layout characters, not US physical guesses; Chromium supplies base keys and a native snapshot adds Shift layers the web API lacks. */
import type { LayoutMapLike } from './detect-option-as-alt'
import type { KeyboardLayoutKeyCharacters } from '../../../../shared/keybindings/keyboard-layout-snapshot'
import { readSnapshot, subscribeLayoutRefresh, type ReadSnapshot } from './keyboard-layout-refresh'
import type { KeyboardLayoutChangeEvent } from '../../../../shared/keybindings/keyboard-layout-events'

type NavigatorWithKeyboard = Navigator & {
  keyboard?: {
    getLayoutMap: () => Promise<LayoutMapLike>
  }
}

type LayoutCharacterCache = {
  layoutMap: LayoutMapLike | null
  nativeKeyCharacters: Record<string, KeyboardLayoutKeyCharacters> | null
}

let cachedLayoutCharacters: LayoutCharacterCache = {
  layoutMap: null,
  nativeKeyCharacters: null
}
let unsubscribeLayoutChange: (() => void) | null = null
let refreshGeneration = 0
let layoutChangeGeneration = 0
let layoutRefreshBlocked = false

async function refreshLayoutMap(read: ReadSnapshot = readSnapshot): Promise<void> {
  if (layoutRefreshBlocked) {
    return
  }
  const generation = ++refreshGeneration
  const keyboard = (window.navigator as NavigatorWithKeyboard).keyboard
  const [layoutResult, snapshotResult] = await Promise.allSettled([
    keyboard?.getLayoutMap?.() ?? Promise.resolve(null),
    read()
  ])
  if (generation !== refreshGeneration) {
    return
  }
  const layoutMap = layoutResult.status === 'fulfilled' ? layoutResult.value : null
  const snapshot = snapshotResult.status === 'fulfilled' ? snapshotResult.value : null
  const nativeKeyCharacters =
    snapshot && Object.keys(snapshot.keyCharacters).length > 0 ? snapshot.keyCharacters : null
  if (layoutMap || nativeKeyCharacters) {
    cachedLayoutCharacters = { layoutMap, nativeKeyCharacters }
  }
}

function refreshAfterKeyboardLayoutChange(
  read: ReadSnapshot,
  event?: KeyboardLayoutChangeEvent
): void {
  if (!event) {
    void refreshLayoutMap(read)
    return
  }
  if (event.generation < layoutChangeGeneration) {
    return
  }
  layoutChangeGeneration = event.generation
  if (event.phase === 'invalidated') {
    layoutRefreshBlocked = true
    cachedLayoutCharacters = { layoutMap: null, nativeKeyCharacters: null }
  } else {
    layoutRefreshBlocked = false
  }
  ++refreshGeneration
  if (event.phase === 'refresh') {
    void refreshLayoutMap(read)
  }
}

/** Initialize once from terminal keyboard setup and refresh on layout changes before Option chords need the map. */
export function prefetchLayoutCharacters(): void {
  if (unsubscribeLayoutChange || typeof window === 'undefined') {
    return
  }
  unsubscribeLayoutChange = subscribeLayoutRefresh(window, refreshAfterKeyboardLayoutChange)
  void refreshLayoutMap()
}

function disposeLayoutCharacterPrefetch(): void {
  ++refreshGeneration
  unsubscribeLayoutChange?.()
  unsubscribeLayoutChange = null
}

if (import.meta !== undefined && import.meta.hot) {
  // Remove global hooks on Vite replacement so HMR cannot accumulate layout listeners.
  import.meta.hot.dispose(disposeLayoutCharacterPrefetch)
}

/** Accept one printable codepoint; dead-key names and empty entries cannot become kitty base keys. */
export function normalizeLayoutBaseCharacter(value: string | undefined): string | undefined {
  return normalizeLayoutCharacter(value?.toLowerCase())
}

function normalizeLayoutCharacter(value: string | null | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  const codePoints = [...value]
  if (codePoints.length !== 1) {
    return undefined
  }
  const codePoint = value.codePointAt(0) as number
  return codePoint < 0x20 ? undefined : value
}

/** Read the current unshifted base character; undefined lets callers use the US fallback table. */
export function getLayoutBaseCharacterForCode(code: string): string | undefined {
  const nativeCharacters = cachedLayoutCharacters.nativeKeyCharacters
  return normalizeLayoutBaseCharacter(
    nativeCharacters
      ? (nativeCharacters[code]?.unmodified ?? undefined)
      : (cachedLayoutCharacters.layoutMap?.get(code) ?? undefined)
  )
}

/** Character produced by this layout with Shift optionally held and Option absent. */
export function getLayoutCharacterForCode(code: string, shifted: boolean): string | undefined {
  if (!shifted) {
    return getLayoutBaseCharacterForCode(code)
  }
  const nativeShifted = normalizeLayoutCharacter(
    cachedLayoutCharacters.nativeKeyCharacters?.[code]?.shifted
  )
  if (nativeShifted) {
    return nativeShifted
  }
  const base = getLayoutBaseCharacterForCode(code)
  if (!code.startsWith('Key') || !base) {
    return undefined
  }
  return normalizeLayoutCharacter(base.toUpperCase())
}
