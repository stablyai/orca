import { isPlainRecord } from '#shared/validation/plain-record'
import { useAppStore } from '@/store'
import {
  currentStartPage,
  shownStartPage,
  startPageDraftScope,
  type StartPageState
} from '@/store/slices/ui/start-page-state'

export type StartPageProjectShortcut = 'search' | 'chat' | 1 | 2 | 3
type Handler = (action: StartPageProjectShortcut) => boolean
const pickers = new Map<string, Handler>()
// The second New can arrive before a lazy-loaded composer mounts. Only that opening may claim it.
const pending = new WeakMap<StartPageState, StartPageProjectShortcut>()

export function requestStartPageProjectShortcut(
  page: StartPageState | undefined,
  action: StartPageProjectShortcut
): boolean {
  if (!page || page.handingOver || page.data.lockProject) {
    return false
  }
  const handle = pickers.get(startPageDraftScope(page))
  if (handle) {
    return handle(action)
  }
  const { resumed } = currentStartPage(page).draft.resume
  if (isPlainRecord(resumed) && resumed.contact) {
    return false
  }
  pending.set(page, action)
  return true
}

export function registerStartPageProjectPicker(scope: string, handle: Handler): () => void {
  pickers.set(scope, handle)
  const page = shownStartPage(useAppStore.getState().startPages)
  if (page && startPageDraftScope(page) === scope) {
    const action = pending.get(page)
    if (action) {
      pending.delete(page)
      handle(action)
    }
  }
  return () => {
    pickers.delete(scope)
  }
}
