import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { CodexRemoteRosterAuthority } from '#shared/agent-hook-listener/providers/codex/codex-state'

/** Ingest-only fields, stripped before the row is stored. */
export type IncomingAgentHookEvent = AgentHookEventPayload & {
  authorityRestartId?: string
  codexRosterAuthority?: CodexRemoteRosterAuthority
  /** The relay echoed this link's current binding for the pane on the owner it proved. */
  rooted?: true
  /** Lifts a deferred tokenless restart fence once status admission commits the row. */
  liftRestartTokenFence?: () => void
  /** Guest-clock age of a spooled relay event handed over on attach. */
  spooledAgeMs?: number
}

/** The event as a row keeps it, with what only its admission reads set apart. */
export function withoutIngestOnlyFields(event: IncomingAgentHookEvent) {
  const {
    authorityRestartId,
    codexRosterAuthority,
    rooted: _rooted,
    liftRestartTokenFence,
    endedByUser: _endedByUser,
    pluginOriginToolRequest: _pluginOriginToolRequest,
    spooledAgeMs: _spooledAgeMs,
    ...payload
  } = event
  return { authorityRestartId, codexRosterAuthority, liftRestartTokenFence, payload }
}
