import { useAppStore } from '@/store/index'

export function setEmulatorTabLabel(tabId: string | undefined, label: string): void {
  if (tabId) {
    useAppStore.getState().setTabLabel(tabId, label)
  }
}
