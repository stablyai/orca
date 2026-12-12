import { useAppStore } from '@/store/index'

const RETIRE_POLL_MS = 100
const RETIRE_POLL_LIMIT = 20

/** The host retires a moved chat's tab; this waits for that and closes a leftover copy only after it. */
export async function dropRetiredChatTab(
  workspaceId: string | null,
  sessionId: string
): Promise<void> {
  if (workspaceId === null) {
    return
  }
  const leftover = () =>
    (useAppStore.getState().unifiedTabsByWorktree[workspaceId] ?? []).filter(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
    )
  for (let poll = 0; poll < RETIRE_POLL_LIMIT && leftover().length > 0; poll++) {
    await new Promise((resolve) => setTimeout(resolve, RETIRE_POLL_MS))
  }
  for (const tab of leftover()) {
    useAppStore.getState().closeUnifiedTab(tab.id)
  }
}
