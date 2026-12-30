import { isPlainRecord } from '#shared/validation/plain-record'
import { useAppStore } from '@/store'
import {
  currentStartPage,
  shownStartPage,
  startPageDraftScope,
  type StartPageState
} from '@/store/slices/ui/start-page-state'

export const START_PAGE_PROJECT_DIGITS = [1, 2, 3, 4, 5] as const
type ProjectDigit = (typeof START_PAGE_PROJECT_DIGITS)[number]
type NewAction = 'search' | 'chat'
type PendingAction = NewAction | 'chat-then-search'
export type StartPageProjectShortcut = PendingAction | ProjectDigit
type Handler = (action: StartPageProjectShortcut) => boolean
const pickers = new Map<string, Handler>()
// The second New can arrive before a lazy-loaded composer mounts. Only that opening may claim it.
const pending = new WeakMap<StartPageState, PendingAction>()

export function requestStartPageProjectShortcut(
  page: StartPageState | undefined,
  action: NewAction | ProjectDigit
): boolean {
  if (!page || page.handingOver || page.data.lockProject) {
    return false
  }
  const handle = pickers.get(startPageDraftScope(page))
  if (handle) {
    return handle(action)
  }
  // Digits belong to workspace navigation until the picker is ready.
  if (typeof action === 'number') {
    return false
  }
  const previous = pending.get(page)
  const { resumed } = currentStartPage(page).draft.resume
  if (action === 'search' && !previous && isPlainRecord(resumed) && resumed.contact) {
    return false
  }
  pending.set(
    page,
    action === 'search' && previous && previous !== 'search' ? 'chat-then-search' : action
  )
  return true
}

export function registerStartPageProjectPicker(
  scope: string,
  handle: Handler,
  surface: 'contact' | 'project' = 'project'
): () => void {
  pickers.set(scope, handle)
  const page = shownStartPage(useAppStore.getState().startPages)
  if (page && startPageDraftScope(page) === scope) {
    const action = pending.get(page)
    if (action) {
      pending.delete(page)
      // Clearing a contact mounts the project picker, which can then open search.
      if (surface === 'contact' && action === 'chat-then-search') {
        if (handle(action)) {
          pending.set(page, 'search')
        }
      } else if (surface === 'project' || action !== 'search') {
        // A search asked for while a contact shows must not open once it goes.
        handle(action)
      }
    }
  }
  return () => {
    pickers.delete(scope)
  }
}
