import { useAppStore } from '@/store'
import type { HostedOwnerMessage } from '@/lib/owner-messages/owner-messages'
import type { Bot } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { botOfWorkspace } from './activity-inbox-bot-workspace'
import { selectMessageHostId } from './activity-inbox-message-source'

export type MessageEntry = Extract<ActivityInboxEntry, { kind: 'message' }>
export type MessageEntryCache = WeakMap<OwnerMessage, MessageEntry>

const paneOnHost = (hostId: string | null | undefined, paneKey: string): string => {
  const host = parseExecutionHostId(hostId)
  return `${host?.kind === 'runtime' ? host.id : LOCAL_EXECUTION_HOST_ID}\u0000${paneIdentityKey(paneKey)}`
}

function messageEntryOf(
  { host, message }: HostedOwnerMessage,
  thread: AgentPaneThread | null,
  bots: readonly Bot[]
): MessageEntry {
  const { worktreeId } = message
  const hostId =
    worktreeId && host.hostId === LOCAL_EXECUTION_HOST_ID
      ? selectMessageHostId(useAppStore.getState(), worktreeId, thread)
      : host.hostId
  return {
    kind: 'message',
    key: `message:${host.hostId}:${message.id}`,
    at: message.createdAt,
    message,
    host,
    thread,
    bot:
      worktreeId && hostId
        ? botOfWorkspace(useAppStore.getState(), bots, { id: worktreeId, hostId })
        : null,
    searchText: [message.title, message.body, host.name ?? '']
      .map((field) => field.toLowerCase())
      .join('\u0000')
  }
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
      // A workspace a paired server reaches over SSH sends its messages through that server.
      const owner = thread.worktree.runtimeOwnerEnvironmentId
      const hostId = owner ? toRuntimeExecutionHostId(owner) : thread.worktree.hostId
      return [paneOnHost(hostId, thread.paneKey), thread]
    })
  )
  return messages.map((hosted) => {
    const { message, host } = hosted
    const thread =
      message.paneKey === null
        ? null
        : (threadByPane.get(paneOnHost(host.hostId, message.paneKey)) ?? null)
    const cached = cache.get(message)
    if (cached?.thread === thread && cached.host === host) {
      return cached
    }
    const entry = messageEntryOf(hosted, thread, bots)
    cache.set(message, entry)
    return entry
  })
}
