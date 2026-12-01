import { useAppStore } from '@/store/index'
import type { BrowserPopoutIntent } from '../../../../../shared/browser/popout/browser-page-popout'

const PAGE_ID_NOT_FIRST_ARGUMENT = new Set(['addBrowserHistoryEntry', 'addBrowserPageAnnotation'])
// Loading ownership is an in-memory token that cannot cross windows.
const DROP_TRAILING_ARGUMENT = new Set(['updateBrowserPageState'])

function intentTargetsPage(intent: BrowserPopoutIntent, pageId: string): boolean {
  const [first] = intent.args
  if (intent.action === 'addBrowserPageAnnotation') {
    return (
      typeof first === 'object' &&
      first !== null &&
      'browserPageId' in first &&
      first.browserPageId === pageId
    )
  }
  if (PAGE_ID_NOT_FIRST_ARGUMENT.has(intent.action)) {
    return true
  }
  return first === pageId
}

/** Applies a write the popout forwarded; the main renderer stays the only owner of browser state. */
export function applyBrowserPopoutIntent(pageId: string, intent: BrowserPopoutIntent): void {
  const state = useAppStore.getState()
  if (!state.browserPoppedOutPageIds[pageId] || !intentTargetsPage(intent, pageId)) {
    return
  }
  const args = DROP_TRAILING_ARGUMENT.has(intent.action) ? intent.args.slice(0, 2) : intent.args
  // oxlint-disable-next-line anti-slop/no-reflect-apply -- the action name is checked against BROWSER_POPOUT_FORWARDED_ACTIONS and its first argument against the popped-out page.
  Reflect.apply(state[intent.action], state, args)
}
