import { randomUUID } from 'node:crypto'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { AUTO_COMPACT_WINDOW_OPTION_ID } from '#shared/agent-session/options/auto-compact-window'
import type { StructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionStartupAttempt } from './structured-agent-session-startup-attempt-contract'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'

export function mintStructuredAgentSessionStartupAttempt(input: {
  record: AgentSessionRecord
  identity: AgentSessionJournalIdentity
  spawnToken: string
  permissionMode?: AgentChatPermissionChoice
  events?: StructuredAgentSessionEventSink
  signal?: AbortSignal
  startupOptions?: Readonly<Record<string, string>>
  attemptId?: string
  accountFence?: AgentSessionAccountHome
}): StructuredAgentSessionStartupAttempt {
  const { record } = input
  const window = record.options?.[AUTO_COMPACT_WINDOW_OPTION_ID]
  // A message's own choices never carry the window, which belongs to the chat.
  const selected =
    input.startupOptions && window !== undefined
      ? { ...input.startupOptions, [AUTO_COMPACT_WINDOW_OPTION_ID]: window }
      : (input.startupOptions ?? record.options)
  const options = record.provider === 'claude' ? { fastMode: 'false', ...selected } : selected
  return {
    attemptId: input.attemptId ?? randomUUID(),
    identity: input.identity,
    fence: record.lease.runtimeFence,
    spawnToken: input.spawnToken,
    launch: {
      location: record.location,
      accountHome: record.accountHome,
      ...(record.launchDirectory === undefined ? {} : { launchDirectory: record.launchDirectory })
    },
    ...(options ? { options } : {}),
    ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
    ...(input.events ? { events: input.events } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.accountFence ? { accountFence: input.accountFence } : {})
  }
}
