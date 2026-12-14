import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { isBotChatTab } from '@/components/bots/bot-workspace'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  CodexTitleChoice,
  CodexTitleConflict
} from '../../../../../shared/agent-session/conversation-naming/codex-title-sync'
import { CODEX_TITLE_SYNC_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { structuredAgentSessionHostSupports } from '../host-capabilities/structured-agent-session-host-support'
import { structuredAgentSessionTargetForTab } from '../session-ownership/structured-agent-session-owner'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { runKeyedSerializedOperation } from '../../../../../shared/concurrency/keyed-serialized-operations'

const queues = new Map<string, Promise<void>>()
const pending = new Map<string, Promise<CodexTitleConflict | null>>()

export function refreshCodexTitle(
  target: RuntimeClientTarget,
  sessionId: string,
  choice?: CodexTitleChoice
): Promise<CodexTitleConflict | null> {
  const sessionKey = JSON.stringify([
    target.kind === 'environment' ? target.environmentId : null,
    sessionId
  ])
  const key = JSON.stringify([sessionKey, choice])
  const existing = pending.get(key)
  if (existing) {
    return existing
  }
  const read = runKeyedSerializedOperation(queues, sessionKey, async () => {
    // A later focus can join a queued observation, but needs a fresh one once it starts.
    if (!choice) {
      pending.delete(key)
    }
    if (!(await structuredAgentSessionHostSupports(target, CODEX_TITLE_SYNC_CAPABILITY))) {
      throw new Error('The chat host is unavailable for title sync.')
    }
    const result = await callRuntimeRpc<{
      conflict: CodexTitleConflict | null
      observed?: boolean
    }>(target, 'agentSession.syncCodexTitle', { sessionId, choice }, { background: true })
    if (result.observed === false) {
      throw new Error('The Codex thread name could not be read.')
    }
    return result.conflict
  }).finally(() => {
    if (choice) {
      pending.delete(key)
    }
  })
  pending.set(key, read)
  return read
}

/** Returning to the app also updates the labels of chats whose panes aren't mounted. */
export function useOpenCodexTabTitleSync(): void {
  useEffect(() => {
    let seen = new Set<string>()
    const refresh = (force: boolean) => {
      const state = useAppStore.getState()
      const workspace = state.workspaceSessionReady && state.activeWorktreeId
      const tabs = workspace ? state.unifiedTabsByWorktree[workspace] : undefined
      const current = new Set<string>()
      for (const tab of tabs ?? []) {
        if (
          tab.contentType !== 'agent-session' ||
          tab.agentSessionAgent !== 'codex' ||
          tab.customLabel ||
          isBotChatTab(tab, state)
        ) {
          continue
        }
        const target = structuredAgentSessionTargetForTab(state, tab)
        if (target) {
          const key = JSON.stringify([target, tab.entityId])
          current.add(key)
          if (force || !seen.has(key)) {
            void refreshCodexTitle(target, tab.entityId).catch(() => {})
          }
        }
      }
      seen = current
    }
    const onFocus = () => refresh(true)
    const stop = useAppStore.subscribe((state, previous) => {
      if (
        state.workspaceSessionReady !== previous.workspaceSessionReady ||
        state.activeWorktreeId !== previous.activeWorktreeId ||
        state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree ||
        state.activeWorkspaceExecutionHostId !== previous.activeWorkspaceExecutionHostId
      ) {
        refresh(false)
      }
    })
    refresh(false)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      stop()
    }
  }, [])
}
