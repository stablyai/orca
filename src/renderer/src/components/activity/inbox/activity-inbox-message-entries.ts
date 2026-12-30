import type { HostedOwnerMessage } from '@/lib/owner-messages/owner-messages'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import type { Bot } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { MessageEntry } from './ActivityInboxMessageRow'

export type MessageEntryCache = WeakMap<OwnerMessage, MessageEntry>

const paneOnHost = (hostId: string | null | undefined, paneKey: string): string => {
  const host = parseExecutionHostId(hostId)
  return `${host?.kind === 'runtime' ? host.id : LOCAL_EXECUTION_HOST_ID}\u0000${paneIdentityKey(paneKey)}`
}

export function buildMessageEntries(
  messages: readonly HostedOwnerMessage[],
  threads: readonly AgentPaneThread[],
  bots: readonly Bot[],
  cache: MessageEntryCache
): MessageEntry[] {
  if (messages.length === 0) {
    return []
  }
  const threadByPane = new Map(
    threads.map((thread) => {
      const owner = thread.worktree.runtimeOwnerEnvironmentId
      const hostId = owner ? toRuntimeExecutionHostId(owner) : thread.worktree.hostId
      return [paneOnHost(hostId, thread.paneKey), thread]
    })
  )
  return messages.map(({ hostId, message }) => {
    const thread = message.paneKey
      ? (threadByPane.get(paneOnHost(hostId, message.paneKey)) ?? null)
      : null
    const cached = cache.get(message)
    if (cached?.thread === thread && cached.hostId === hostId) {
      return cached
    }
    const entry: MessageEntry = {
      kind: 'message',
      key: `message:${hostId}:${message.id}`,
      at: message.createdAt,
      message,
      hostId,
      thread,
      bot: findBotByWorkspace(bots, message.worktreeId, hostId),
      searchText: foldSearchText(`${message.title}\u0000${message.body}`)
    }
    cache.set(message, entry)
    return entry
  })
}
