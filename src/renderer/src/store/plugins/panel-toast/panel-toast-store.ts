import { create } from 'zustand'
import { PANEL_TOAST_DURATION_MS, type PanelToast } from '../../../../../shared/plugins/panel-toast'

export type ActivePanelToast = PanelToast & {
  id: number
  expiresAt: number
  /** The frame instance that accepted it; a replacement document must not inherit it. */
  ownerInstanceId: string
}

type PanelToastState = {
  /** One notice per panel tab: a newer call replaces the one already showing. */
  toasts: Record<string, ActivePanelToast>
  show: (tabKey: string, toast: PanelToast, ownerInstanceId: string) => void
  dismiss: (tabKey: string, id: number) => void
}

let nextToastId = 0

export const usePluginPanelToastStore = create<PanelToastState>((set) => ({
  toasts: {},
  show: (tabKey, toast, ownerInstanceId) =>
    set((state) => ({
      toasts: {
        ...state.toasts,
        [tabKey]: {
          ...toast,
          id: ++nextToastId,
          expiresAt: Date.now() + PANEL_TOAST_DURATION_MS,
          ownerInstanceId
        }
      }
    })),
  dismiss: (tabKey, id) =>
    set((state) => {
      const current = state.toasts[tabKey]
      if (!current || current.id !== id) {
        return state
      }
      const toasts = { ...state.toasts }
      delete toasts[tabKey]
      return { toasts }
    })
}))

export function showPluginPanelToast(
  tabKey: string,
  toast: PanelToast,
  ownerInstanceId: string
): void {
  usePluginPanelToastStore.getState().show(tabKey, toast, ownerInstanceId)
}
