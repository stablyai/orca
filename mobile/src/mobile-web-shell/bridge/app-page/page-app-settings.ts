import { useSyncExternalStore } from 'react'
import type { BridgeAppAction } from './bridge-app-page'
import type { BridgeAppSettings } from './bridge-app-settings'
import { readPageComputers } from './page-computers'

const never = (): (() => void) => () => {}

export function readAppSettings(): BridgeAppSettings | null {
  return readPageComputers()?.facts().settings ?? null
}

export function onAppSettings(listener: () => void): () => void {
  return (readPageComputers()?.onFacts ?? never)(listener)
}

/** The app's side of Settings, on an app page; null anywhere else. */
export function useAppSettings(): BridgeAppSettings | null {
  return useSyncExternalStore(onAppSettings, readAppSettings)
}

/** Whether the app did it. */
export async function askApp(action: BridgeAppAction): Promise<boolean> {
  const computers = readPageComputers()
  return computers !== null && (await computers.act(action)).done
}

/** What the app answered; the caller reads its shape. */
export async function askAppFor(action: BridgeAppAction, signal?: AbortSignal): Promise<unknown> {
  const computers = readPageComputers()
  if (computers === null) {
    throw new Error('this page has no app to ask')
  }
  return (await computers.act(action, signal)).value
}
