import type { MobileSessionTab } from './mobile-session-tabs'

export type PreviewChatTab = Extract<MobileSessionTab, { type: 'agent-session' }>

type ReconcilePreviewChatTabResult = {
  preview: PreviewChatTab | null
  tabs: MobileSessionTab[]
  /** When the host promotes the previewed session to a real tab, hand selection to its host tab id. */
  migratedTabId: string | null
}

/** Keeps a phone-local preview of a tabless background run visible while active, and hands off cleanly once the host promotes it or the user leaves it. */
export function reconcilePreviewChatTab(input: {
  preview: PreviewChatTab | null
  hostTabs: MobileSessionTab[]
  /** The host's own listed tabs (`result.tabs`), excluding locally retained rows on unverifiable frames. */
  listedHostTabs?: readonly MobileSessionTab[]
  followsHost: boolean
  activeTabId: string | null
  selectedTabId: string | null
  pendingTabId: string | null
}): ReconcilePreviewChatTabResult {
  const {
    preview,
    hostTabs,
    listedHostTabs = hostTabs,
    followsHost,
    activeTabId,
    selectedTabId,
    pendingTabId
  } = input
  if (!preview) {
    return { preview: null, tabs: hostTabs, migratedTabId: null }
  }
  const promoted = listedHostTabs.find(
    (tab) => tab.type === 'agent-session' && tab.sessionId === preview.sessionId
  )
  const viewing =
    activeTabId === preview.id || selectedTabId === preview.id || pendingTabId === preview.id
  if (promoted) {
    const tabs = promoted.id === preview.id ? hostTabs : withoutPreviewChatTab(hostTabs, preview.id)
    return { preview: null, tabs, migratedTabId: viewing && !followsHost ? promoted.id : null }
  }
  const withoutRetained = withoutPreviewChatTab(hostTabs, preview.id)
  if (followsHost || !viewing) {
    return { preview: null, tabs: withoutRetained, migratedTabId: null }
  }
  return {
    preview,
    tabs: [...withoutRetained, { ...preview, isActive: false }],
    migratedTabId: null
  }
}

export function withoutPreviewChatTab(
  tabs: readonly MobileSessionTab[],
  previewTabId: string | null | undefined
): MobileSessionTab[] {
  return previewTabId ? tabs.filter((tab) => tab.id !== previewTabId) : [...tabs]
}
