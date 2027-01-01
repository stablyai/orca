import { useSyncExternalStore } from 'react'
import { askApp } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import type { SentWorkspace } from '../new-workspace/sent/sent-workspaces'

const never = (): (() => void) => () => {}
const NONE: readonly SentWorkspace[] = []

const onDismiss = (id: number): void =>
  void askApp({ action: 'dismiss-sent-workspace', id }).catch(() => undefined)

/** The app's launcher sends the workspaces, so the app says what became of them. */
export function useHomeSentWorkspaces() {
  const computers = readPageComputers()
  const sent = useSyncExternalStore(
    computers?.onFacts ?? never,
    () => computers?.facts().sentWorkspaces ?? NONE
  )
  return { sent, onDismiss }
}
