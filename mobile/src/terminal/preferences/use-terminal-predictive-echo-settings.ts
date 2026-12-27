import { useCallback, useSyncExternalStore } from 'react'
import type {
  PredictiveEchoMode,
  PredictiveEchoStyle
} from '../../../../src/shared/terminal/predictive-echo/contracts'
import {
  DEFAULT_PREDICTIVE_ECHO_MODE,
  DEFAULT_PREDICTIVE_ECHO_STYLE,
  normalizePredictiveEchoMode,
  normalizePredictiveEchoStyle
} from '../../../../src/shared/terminal/predictive-echo/settings'
import { useShellStorage } from '../../platform/shell-storage/shell-storage'
import { multiGetAsyncStorage } from '../../storage/async-storage-batch'
import { persistMirrored, subscribeMirroredKey } from '../../storage/mirrored-storage-keys'
import { subscribeToNothing } from '../../../../src/shared/collections/subscribe-to-nothing'

const MODE_KEY = 'orca:terminalPredictiveEchoMode'
const STYLE_KEY = 'orca:terminalPredictiveEchoStyle'

export type MobileTerminalPredictiveEchoSettings = {
  readonly mode: PredictiveEchoMode
  readonly style: PredictiveEchoStyle
  readonly setMode: (mode: PredictiveEchoMode) => void
  readonly setStyle: (style: PredictiveEchoStyle) => void
}

let snapshot = {
  mode: DEFAULT_PREDICTIVE_ECHO_MODE,
  style: DEFAULT_PREDICTIVE_ECHO_STYLE
}
let modeRev = 0
let styleRev = 0
let pendingModeWrites = 0
let pendingStyleWrites = 0
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()
let mirroredUnsubs: (() => void)[] | null = null
function publish(nextMode: PredictiveEchoMode, nextStyle: PredictiveEchoStyle): void {
  if (nextMode === snapshot.mode && nextStyle === snapshot.style) {
    return
  }
  snapshot = { mode: nextMode, style: nextStyle }
  for (const listener of listeners) {
    listener()
  }
}

async function reload(): Promise<void> {
  const mRev = modeRev
  const sRev = styleRev
  await writeChain
  let rawMode: string | null
  let rawStyle: string | null
  try {
    const [modeValue = null, styleValue = null] = await multiGetAsyncStorage([MODE_KEY, STYLE_KEY])
    rawMode = modeValue
    rawStyle = styleValue
  } catch {
    return
  }
  const nextMode = modeRev === mRev ? normalizePredictiveEchoMode(rawMode) : snapshot.mode
  const nextStyle = styleRev === sRev ? normalizePredictiveEchoStyle(rawStyle) : snapshot.style
  publish(nextMode, nextStyle)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    mirroredUnsubs = [
      subscribeMirroredKey(MODE_KEY, (raw) => {
        if (pendingModeWrites > 0) {
          return
        }
        modeRev += 1
        publish(normalizePredictiveEchoMode(raw), snapshot.style)
      }),
      subscribeMirroredKey(STYLE_KEY, (raw) => {
        if (pendingStyleWrites > 0) {
          return
        }
        styleRev += 1
        publish(snapshot.mode, normalizePredictiveEchoStyle(raw))
      })
    ]
    void reload()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && mirroredUnsubs) {
      for (const unsub of mirroredUnsubs) {
        unsub()
      }
      mirroredUnsubs = null
    }
  }
}

const readSnapshot = () => snapshot

export function useTerminalPredictiveEchoSettings(): MobileTerminalPredictiveEchoSettings {
  const shellStorage = useShellStorage()
  const saved = useSyncExternalStore(
    shellStorage === null ? subscribe : subscribeToNothing,
    readSnapshot,
    readSnapshot
  )

  const setMode = useCallback((next: PredictiveEchoMode) => {
    const normalized = normalizePredictiveEchoMode(next)
    modeRev += 1
    pendingModeWrites += 1
    publish(normalized, snapshot.style)
    writeChain = writeChain
      .then(() => persistMirrored(MODE_KEY, normalized))
      .catch(() => {})
      .finally(() => {
        pendingModeWrites -= 1
      })
  }, [])

  const setStyle = useCallback((next: PredictiveEchoStyle) => {
    const normalized = normalizePredictiveEchoStyle(next)
    styleRev += 1
    pendingStyleWrites += 1
    publish(snapshot.mode, normalized)
    writeChain = writeChain
      .then(() => persistMirrored(STYLE_KEY, normalized))
      .catch(() => {})
      .finally(() => {
        pendingStyleWrites -= 1
      })
  }, [])

  return {
    mode: shellStorage === null ? saved.mode : normalizePredictiveEchoMode(shellStorage[MODE_KEY]),
    style:
      shellStorage === null ? saved.style : normalizePredictiveEchoStyle(shellStorage[STYLE_KEY]),
    setMode,
    setStyle
  }
}
