import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import type { UISliceOffices } from './ui-slice-contract-offices'
import {
  goToWorktreeHistoryIndex,
  rewindHistoryIndexPastView
} from './workspace-navigation-history'
import {
  addOffice,
  addOfficePost,
  addOfficePostSession,
  removeOffice,
  setOfficeBotMode,
  setOfficeMemberEnabled,
  updateOfficeSettings
} from '../../../../../shared/offices/office-edits'
import { MAX_OFFICES, type Office } from '../../../../../shared/offices/office-record'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export function createUiOfficeActions(set: UISliceSet, get: UISliceGet): Partial<UISlice> {
  /** Pure edits return the same list for no-ops, so an unchanged office never schedules a write. */
  const apply = (edit: (offices: Office[]) => Office[]): boolean => {
    const before = get().offices
    const after = edit(before)
    if (after === before) {
      return false
    }
    set({ offices: after })
    return true
  }

  const actions: UISliceOffices = {
    offices: [],
    activeOfficeId: null,
    officeDialog: null,
    previousViewBeforeOffice: 'terminal',
    setOfficeDialog: (dialog) => set({ officeDialog: dialog }),
    openOffice: (officeId) => {
      if (!get().offices.some((office) => office.id === officeId)) {
        return
      }
      get().recordViewVisit({ kind: 'office', officeId })
      set((state) => ({
        activeOfficeId: officeId,
        activeView: 'office',
        previousViewBeforeOffice:
          state.activeView === 'office' ? state.previousViewBeforeOffice : state.activeView
      }))
    },
    closeOfficePage: () => {
      // Why: Back can reach an office whose saved return view belongs to a later visit, so closing
      // returns to the history entry before the office, keeping the page and the cursor together.
      const state = get()
      const index = rewindHistoryIndexPastView(state, 'office')
      if (index !== state.worktreeNavHistoryIndex && goToWorktreeHistoryIndex(get, set, index)) {
        return
      }
      set({ activeView: state.previousViewBeforeOffice })
    },
    createOffice: (settings) => {
      const id = createNonSecureContextUuid()
      return apply((offices) => addOffice(offices, { ...settings, id, createdAt: Date.now() }))
        ? id
        : null
    },
    updateOffice: (officeId, settings) => {
      apply((offices) => updateOfficeSettings(offices, officeId, settings))
    },
    deleteOffice: (officeId) => {
      if (!apply((offices) => removeOffice(offices, officeId))) {
        return
      }
      if (get().activeOfficeId === officeId) {
        set({ activeOfficeId: null })
        if (get().activeView === 'office') {
          get().closeOfficePage()
        }
      }
    },
    restoreOffice: (office) => {
      apply((offices) =>
        offices.some((existing) => existing.id === office.id) || offices.length >= MAX_OFFICES
          ? offices
          : [...offices, office]
      )
    },
    setOfficeMemberEnabled: (officeId, agent, enabled) => {
      apply((offices) => setOfficeMemberEnabled(offices, officeId, agent, enabled))
    },
    setOfficeBotMode: (officeId, mode) => {
      apply((offices) => setOfficeBotMode(offices, officeId, mode))
    },
    addOfficePost: (officeId, text) => {
      const id = createNonSecureContextUuid()
      return apply((offices) => addOfficePost(offices, officeId, { id, text, at: Date.now() }))
        ? id
        : null
    },
    addOfficePostSession: (officeId, postId, session) => {
      apply((offices) => addOfficePostSession(offices, officeId, postId, session))
    }
  }
  return actions
}
