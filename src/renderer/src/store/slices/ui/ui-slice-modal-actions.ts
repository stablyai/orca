import { createCmdJOpenSession } from '@/lib/workspace/search/palette/cmd-j-open-session'
import { signalPageChosen } from '@/lib/workspace/activation/workspace-activation-signal'
import type { UISlice } from './ui-slice-contract'
import { isWorkspaceCreationTip } from './ui-slice-contextual-tour-progression'
import { deleteNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import { sameNativeChatComposerDraftContent } from '@/store/native-chat/drafts/native-chat-composer-draft-comparison'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { settleEvictedModalData } from './modal-slot-dismissal'
import { deleteStartPageEntry } from './start-page-entries'
import { clearStartPageOpener, rememberStartPageOpener } from './start-page-opener'
import {
  currentStartPage,
  reportStartPageDraft,
  findStartPage,
  leaveStartPage,
  markStartPageHandingOver,
  NO_START_PAGES,
  openStartPage,
  parkStartPage,
  restStartPage,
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
      candidate.handingOver ||
      currentStartPage(candidate).draft.text !== '' ||
      worktreeNavHistory.some(
        (entry) =>
          typeof entry === 'object' && entry.kind === 'start-page' && entry.id === candidate.id
      )
  )
  return { startPages, worktreeNavHistory, worktreeNavHistoryIndex }
}

export function createUiModalActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  const terminalDeliveries = new Map<string, symbol>()
  const visit = (state: AppState, pages: StartPages, closeModal = false): void => {
    rememberStartPageOpener(selectStartPageShown(state))
    signalPageChosen()
    const patch = startPageVisit(state, pages)
    set({
      ...patch,
      activeView: 'terminal',
      ...(closeModal ? { activeModal: 'none' as const, modalData: {} } : {})
    })
    deleteDroppedTasks(state.startPages, patch.startPages)
  }

  const change = (update: (pages: StartPages) => StartPages): void => {
    const state = get()
    const before = state.startPages
    const startPages = update(before)
    if (startPages !== before) {
      const hidShown =
        shownStartPage(before) !== undefined && shownStartPage(startPages) === undefined
      set({
        startPages,
        ...(hidShown
          ? { worktreeNavHistoryIndex: historyIndexAfterLeavingStartPage(state, state.activeView) }
          : {})
      })
      deleteDroppedTasks(before, startPages)
    }
  }
  return {
    activeModal: 'none',
    modalData: {},
    hookQuestionOverComposer: null,
    startPages: NO_START_PAGES,
    openStartPage: (data = {}) => {
      const state = get()
      if (state.settings?.experimentalUnifiedSidebar !== true) {
        return
      }
      visit(state, openStartPage(state.startPages, data, state))
    },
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
    restStartPage: (id) => change((pages) => restStartPage(pages, id)),
    markStartPageHandingOver: (id, handingOver) =>
      change((pages) => markStartPageHandingOver(pages, id, handingOver)),
    finishStartPageDraft: (submitted, delivery) => {
      const { scope } = submitted
      const page = findStartPage(get().startPages, scope)
      if (delivery) {
        const token = Symbol()
        terminalDeliveries.set(scope, token)
        if (page) {
          change((pages) =>
            updateStartPage(pages, page.id, (current) => ({ ...current, terminalDelivery: token }))
          )
        }
        void delivery
          .catch(() => false)
          .then((arrived) => {
            if (terminalDeliveries.get(scope) !== token) {
              return
            }
            terminalDeliveries.delete(scope)
            const current = findStartPage(get().startPages, scope)
            if (arrived) {
              get().finishStartPageDraft(submitted)
            }
            if (current) {
              change((pages) =>
                updateStartPage(pages, current.id, (saved) =>
                  saved.terminalDelivery === token
                    ? { ...saved, terminalDelivery: undefined }
                    : saved
                )
              )
            }
          })
        return
      }
      if (
        page?.shown ||
        !sameNativeChatComposerDraftContent(readNativeChatComposerDraft(scope), submitted)
      ) {
        return
      }
      if (page) {
        change((pages) => updateStartPage(pages, page.id, () => null))
        return
      }
      // The setting went off meanwhile, which left the page saved for it to come back.
      deleteNativeChatComposerDraft(scope)
      deleteStartPageEntry(scope)
    },
    showStartPage: (id) => {
      const state = get()
      visit(state, showStartPage(state.startPages, id, state))
    },
    restoreStartPages: (saved) =>
      change((pages) => restoreStartPages(pages, saved, terminalDeliveries)),
    reportStartPageDraft: (id, draft) => reportStartPageDraft(get().startPages, id, draft),
    closeStartPage: (id) => {
      if (id !== 'all') {
        change((pages) => updateStartPage(pages, id, () => null))
        return
      }
      clearStartPageOpener()
      const state = get()
      if (state.startPages.length === 0) {
        return
      }
      const shown = shownStartPage(state.startPages)
      const activeView =
        shown && state.activeView === 'terminal' && shown.returnTo !== 'terminal'
          ? shown.returnTo
          : state.activeView
      // The setting went off: what is typed waits, saved, for it to come back.
      set({
        startPages: NO_START_PAGES,
        ...(activeView !== state.activeView ? { activeView } : {}),
        ...(shown
          ? { worktreeNavHistoryIndex: historyIndexAfterLeavingStartPage(state, activeView) }
          : {})
      })
    },
    openModal: (modal, data = {}) => {
      const state = get()
      const opensComposer = modal === 'new-workspace-composer' && !data.directSetup
      const opensStartPage = opensComposer && state.settings?.experimentalUnifiedSidebar === true
      // New and its shortcut must finish the same tip before the composer suppresses it.
      if (
        opensComposer &&
        (data.telemetrySource === 'sidebar' || data.telemetrySource === 'shortcut') &&
        isWorkspaceCreationTip(state)
      ) {
        state.completeContextualTour()
        if (
          !opensStartPage &&
          data.lockProject !== true &&
          state.repos.length > 0 &&
          !state.contextualToursSeenIds.includes('workspace-creation')
        ) {
          data = { ...data, contextualTourSource: 'workspace_creation_modal' }
        }
      }
      if (modal === 'add-repo' || modal === 'create-worktree') {
        get().recordFeatureInteraction?.('workspace-creation')
      }
      const { modalData: evicted, hookQuestionOverComposer: evictedQuestion } = get()
      if (evictedQuestion) {
        set({ hookQuestionOverComposer: null })
        settleEvictedModalData(evictedQuestion)
      }
      if (opensStartPage) {
        // A modal focus hint must not distinguish otherwise identical start-page drafts.
        const { restoreBrowserFocus: _focus, ...pageData } = data
        visit(state, openStartPage(state.startPages, pageData, state), true)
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
    },
    askHookQuestion: (question) => {
      const { activeModal, openModal } = get()
      // While its chunk loads there is no text to keep, and it would mount over the question.
      if (
        activeModal === 'new-workspace-composer' &&
        document.querySelector('[role="dialog"] [data-workspace-composer-root]')
      ) {
        set({ hookQuestionOverComposer: question })
      } else {
        openModal('confirm-orca-yaml-hooks', question)
      }
    },
    closeHookQuestion: () => {
      const { activeModal, closeModal, hookQuestionOverComposer } = get()
      if (hookQuestionOverComposer) {
        set({ hookQuestionOverComposer: null })
      } else if (activeModal === 'confirm-orca-yaml-hooks') {
        closeModal()
      }
    }
  }
}
