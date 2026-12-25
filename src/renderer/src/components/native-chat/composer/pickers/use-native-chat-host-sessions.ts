import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getRuntimeTargetForWorktreeOwner } from '@/lib/files/access/file-owner-runtime-target'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/components/bots/workspaces/bot-workspace'
import { chatWorkspaceByTabId as findTerminalTabWorktreeId } from '../../../../lib/agent-session/tab-identity/structured-chat-tab-index'
import type { AgentListResult } from '../../../../../../shared/agent-conversations/agent-conversation-contracts'
import type { RuntimeTerminalListResult } from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { NativeChatMentionFiles } from './use-native-chat-mention-files'
import {
  hostSessionMentions,
  NO_HOST_SESSION_MENTIONS,
  rankHostSessionMentions,
  type HostSessionLists,
  type HostSessionSelf
} from './native-chat-host-session-mentions'

const LIST_TIMEOUT_MS = 5_000
// As `agent.list` reads every workspace, no terminal page may hide one.
const TERMINAL_LIST_LIMIT = 10_000
// The `@` list shows at most this many of each kind for a query, as it caps files.
const ROWS_PER_KIND = 8
const NO_VALUES: readonly string[] = []

/** The host's other chats and terminals for `@` (`query` non-null while open), read once each
 *  time it opens; without `self`, none. */
export function useNativeChatHostSessions(
  query: string | null,
  self: HostSessionSelf | undefined,
  { terminalTabId, structuredWorktreeId }: { terminalTabId: string; structuredWorktreeId?: string }
) {
  const paneKey = self?.paneKey
  const sessionId = self?.sessionId
  const ptyId = self?.ptyId ?? null
  const open = query !== null && paneKey !== undefined
  // 'pending' while the lists are on their way, so Enter waits for them as it waits for files.
  const [lists, setLists] = useState<HostSessionLists | 'pending' | null>(null)
  useEffect(() => {
    setLists(null)
    if (!open) {
      return
    }
    const state = useAppStore.getState()
    const target = getRuntimeTargetForWorktreeOwner(
      state,
      structuredWorktreeId ?? findTerminalTabWorktreeId(state.tabsByWorktree, terminalTabId)
    )
    if (!target) {
      return
    }
    setLists('pending')
    const hostId = getRuntimeTargetHostId(target)
    let live = true
    void Promise.allSettled([
      callRuntimeRpc<AgentListResult>(target, 'agent.list', {}, { timeoutMs: LIST_TIMEOUT_MS }),
      callRuntimeRpc<RuntimeTerminalListResult>(
        target,
        'terminal.list',
        { limit: TERMINAL_LIST_LIMIT, includeVisualLayouts: false, includePreview: false },
        { timeoutMs: LIST_TIMEOUT_MS }
      )
    ]).then(([agents, terminals]) => {
      if (!live) {
        return
      }
      // With bots off a bot's home is a plain folder.
      const bots = readBotsEnabled() ? readBots() : []
      setLists({
        hostKey: target.kind === 'local' ? 'local' : target.environmentId,
        agents: agents.status === 'fulfilled' ? agents.value.agents : [],
        terminals: terminals.status === 'fulfilled' ? terminals.value.terminals : [],
        isBotHome: (worktreeId) => findBotByWorkspace(bots, worktreeId, hostId) !== null
      })
    })
    return () => {
      live = false
    }
  }, [open, structuredWorktreeId, terminalTabId])
  const mentions = useMemo(() => {
    return lists && lists !== 'pending' && paneKey !== undefined
      ? hostSessionMentions(lists, { paneKey, sessionId, ptyId })
      : NO_HOST_SESSION_MENTIONS
  }, [lists, paneKey, sessionId, ptyId])
  return useMemo(
    () => ({
      loading: lists === 'pending',
      chats: mentions.chats,
      terminals: mentions.terminals,
      references: mentions.references,
      values:
        query === null
          ? NO_VALUES
          : [
              ...rankHostSessionMentions(mentions.chats, query).slice(0, ROWS_PER_KIND),
              ...rankHostSessionMentions(mentions.terminals, query).slice(0, ROWS_PER_KIND)
            ]
    }),
    [lists, mentions, query]
  )
}

/** The host's chats and terminals before the files; still loading while either list is. */
export function withHostSessions(
  files: NativeChatMentionFiles,
  host: { loading: boolean; values: readonly string[] }
): NativeChatMentionFiles {
  return host.loading || host.values.length > 0
    ? {
        ...files,
        loading: files.loading || host.loading,
        files: [...host.values, ...files.files]
      }
    : files
}

/** A chat composer's `@` scope: its terminal tab, its structured chat, and its own pane and terminal. */
export function nativeChatMentionScope(
  terminalTabId: string,
  chat: { worktreeId?: string; sessionId?: string } | undefined,
  paneKey: string,
  ptyId: string | null
): { terminalTabId: string; structuredWorktreeId: string | undefined; self: HostSessionSelf } {
  return {
    terminalTabId,
    structuredWorktreeId: chat?.worktreeId,
    self: { paneKey, sessionId: chat?.sessionId, ptyId }
  }
}
