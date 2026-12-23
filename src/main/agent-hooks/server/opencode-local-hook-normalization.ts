// OpenCode TUI posts share one server envelope; admission, binder kicks and session
// binding all ride the shared registry so standalone and shared posts stay ordered.

import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { retainOpenCodeWriterTopology } from './cli-writer-observation'
import {
  bindOpenCodeTuiSession,
  isOpenCodeSharedServerPost
} from '../../../shared/agent-hook-listener/opencode-session-registry'
import type { NormalizedLocalHook } from './server-types'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'

/** Server-side callbacks the extracted opencode path needs; the ingest class binds them to `this`. */
export type OpenCodeLocalHookHost = {
  state: HookListenerState
  env: string
  getAgentStatusDisposition(
    paneKey: string,
    identity: Record<string, unknown>
  ): 'accept' | 'restart' | 'suppress'
  observations: { rebind(paneKey: string): void }
  kickOpenCodeBinder(source: AgentHookSource): void
}

export function normalizeOpenCodeLocalHookPayload(
  host: OpenCodeLocalHookHost,
  source: AgentHookSource,
  body: unknown,
  isReplay: boolean
): NormalizedLocalHook {
  const event = normalizeHookPayload(host.state, source, body, host.env, {
    isReplay,
    admitOpenCodeTui: (identity) => {
      const disposition = host.getAgentStatusDisposition(identity.paneKey, {
        ...identity,
        source,
        isReplay
      })
      if (disposition === 'restart') {
        host.observations.rebind(identity.paneKey)
      }
      return disposition !== 'suppress'
    }
  })
  retainOpenCodeWriterTopology(event, source, body)
  if (event?.hookEventName === 'SessionStart' && isOpenCodeSharedServerPost(source, body)) {
    host.kickOpenCodeBinder(source)
  }
  return {
    event,
    onAccepted: () => bindOpenCodeTuiSession(host.state, source, body, event?.providerSession?.id)
  }
}
