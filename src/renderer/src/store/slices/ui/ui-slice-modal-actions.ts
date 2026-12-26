import { createCmdJOpenSession } from '@/lib/workspace/search/palette/cmd-j-open-session'
import type { UISlice } from './ui-slice-contract'
import { settleEvictedModalData } from './modal-slot-dismissal'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createUiModalActions(set: AppStoreSet, get: AppStoreGet): Partial<UISlice> {
  return {
    activeModal: 'none',
    modalData: {},
    openModal: (modal, data = {}) => {
      if (modal === 'add-repo' || modal === 'create-worktree') {
        get().recordFeatureInteraction?.('workspace-creation')
      }
      const evicted = get().modalData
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
