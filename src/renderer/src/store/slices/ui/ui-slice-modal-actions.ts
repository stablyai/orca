import { createCmdJOpenSession } from '@/lib/workspace/search/palette/cmd-j-open-session'
import type { UISlice } from './ui-slice-contract'
import { deleteNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { settleEvictedModalData } from './modal-slot-dismissal'
import { rememberStartPageOpener } from './start-page-opener'
import {
  findStartPage,
  leaveStartPage,
  NO_START_PAGES,
  openStartPage,
  parkStartPage,
  restoreStartPages,
  selectStartPageShown,
  showStartPage,
  shownStartPage,
  startPageDraftScope,
  type StartPages,
  updateStartPage
} from './start-page-state'
import type { AppStoreGet, AppStoreSet } from '../../types'

/** A page takes its task with it, even one that only holds line breaks and so was never a draft. */
function deleteDroppedTasks(before: StartPages, after: StartPages): void {
  for (const page of before) {
    if (!after.some(({ id }) => id === page.id)) {
      deleteNativeChatComposerDraft(startPageDraftScope(page))
    }
  }
}

export function createUiModalActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  // Off, there is never a page, so nothing may be written either.
  const change = (update: (pages: StartPages) => StartPages): void => {
    const before = get().startPages
    const startPages = update(before)
    if (startPages !== before) {
      set({ startPages })
      deleteDroppedTasks(before, startPages)
    }
  }
  return {
    activeModal: 'none',
    modalData: {},
    startPages: NO_START_PAGES,
    leaveStartPage: (options) => {
      const { startPages, activeView, setActiveView } = get()
      const returnTo = shownStartPage(startPages)?.returnTo
      change(leaveStartPage)
      if (options?.returns && returnTo && activeView !== returnTo) {
        setActiveView(returnTo)
      }
    },
    parkStartPage: (id, data) => change((pages) => parkStartPage(pages, id, data)),
    finishStartPageDraft: ({ scope, text }) => {
      const page = findStartPage(get().startPages, scope)
      if (page && !page.shown && readNativeChatComposerDraft(scope).text === text) {
        change((pages) => updateStartPage(pages, page.id, () => null))
      }
    },
    showStartPage: (id) => {
      const state = get()
      const { activeView, setActiveView } = state
      rememberStartPageOpener(selectStartPageShown(state))
      change((pages) => showStartPage(pages, id, state))
      if (activeView !== 'terminal') {
        setActiveView('terminal')
      }
    },
    restoreStartPages: (saved) => change((pages) => restoreStartPages(pages, saved)),
    reportStartPageDraft: (id, draft) =>
      change((pages) => updateStartPage(pages, id, (page) => ({ ...page, draft }))),
    setStartPageDiscarded: (id, discarded) =>
      change((pages) =>
        updateStartPage(pages, id, ({ discarded: _was, ...page }) =>
          discarded ? { ...page, shown: false, discarded } : page
        )
      ),
    closeStartPage: (id) => {
      if (id !== 'all') {
        change((pages) => updateStartPage(pages, id, () => null))
      } else if (get().startPages.length > 0) {
        // The setting went off: what is typed waits, saved, for it to come back.
        set({ startPages: NO_START_PAGES })
      }
    },
    openModal: (modal, data = {}) => {
      if (modal === 'add-repo' || modal === 'create-worktree') {
        get().recordFeatureInteraction?.('workspace-creation')
      }
      const evicted = get().modalData
      if (
        modal === 'new-workspace-composer' &&
        get().settings?.experimentalUnifiedSidebar === true &&
        !data.directSetup
      ) {
        const state = get()
        const { startPages, activeView, setActiveView } = state
        const opened = openStartPage(startPages, data, state)
        rememberStartPageOpener(selectStartPageShown(state))
        set({
          activeModal: 'none',
          modalData: {},
          startPages: opened
        })
        deleteDroppedTasks(startPages, opened)
        settleEvictedModalData(evicted)
        if (activeView !== 'terminal') {
          setActiveView('terminal')
        }
        return
      }
      set({
        activeModal: modal,
        // Each palette opening owns its selection and buffered shortcuts, even with a reused seed.
        modalData: modal === 'worktree-palette' ? createCmdJOpenSession(data) : data
      })
      settleEvictedModalData(evicted)
    },
    closeModal: () => {
      const evicted = get().modalData
      set({ activeModal: 'none', modalData: {} })
      settleEvictedModalData(evicted)
    }
  }
}
