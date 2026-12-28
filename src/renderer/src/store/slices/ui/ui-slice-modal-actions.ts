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
import {
  appendHistoryEntry,
  historyIndexAfterLeavingStartPage
} from './workspace-navigation-history'
import type { AppState, AppStoreGet, AppStoreSet } from '../../types'

/** A page takes its task with it, even one that only holds line breaks and so was never a draft. */
function deleteDroppedTasks(before: StartPages, after: StartPages): void {
  const remaining = new Set(after.map((page) => page.id))
  for (const page of before) {
    if (!remaining.has(page.id)) {
      deleteNativeChatComposerDraft(startPageDraftScope(page))
    }
  }
}

function startPageVisit(state: AppState, pages: StartPages) {
  const page = shownStartPage(pages)
  if (!page || state.isNavigatingHistory) {
    return { startPages: pages }
  }
  const { worktreeNavHistory, worktreeNavHistoryIndex } = appendHistoryEntry(state, {
    kind: 'start-page',
    id: page.id
  })
  // Drop unmounted blank pages when their history branch has gone away.
  const startPages = pages.filter(
    (candidate) =>
      candidate.shown ||
      candidate.draft.text !== '' ||
      worktreeNavHistory.some(
        (entry) =>
          typeof entry === 'object' && entry.kind === 'start-page' && entry.id === candidate.id
      )
  )
  return { startPages, worktreeNavHistory, worktreeNavHistoryIndex }
}

export function createUiModalActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  const visit = (state: AppState, pages: StartPages, closeModal = false): void => {
    rememberStartPageOpener(selectStartPageShown(state))
    const patch = startPageVisit(state, pages)
    set({
      ...patch,
      activeView: 'terminal',
      ...(closeModal ? { activeModal: 'none' as const, modalData: {} } : {})
    })
    deleteDroppedTasks(state.startPages, patch.startPages)
  }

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
      const state = get()
      const page = shownStartPage(state.startPages)
      if (!page) {
        return
      }
      const activeView = options?.returns ? page.returnTo : state.activeView
      set({
        startPages: leaveStartPage(state.startPages),
        activeView,
        worktreeNavHistoryIndex: historyIndexAfterLeavingStartPage(state, activeView)
      })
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
      visit(state, showStartPage(state.startPages, id, state))
    },
    restoreStartPages: (saved) => change((pages) => restoreStartPages(pages, saved)),
    reportStartPageDraft: (id, draft) => {
      const before = get().startPages
      const startPages = updateStartPage(before, id, (page) => ({ ...page, draft }))
      if (startPages !== before) {
        set({ startPages })
      }
    },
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
        visit(state, openStartPage(state.startPages, data, state), true)
        settleEvictedModalData(evicted)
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
