import type { z } from 'zod'
import { defineMethod } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  ORCAD_TERMINAL_CENSUS_METHOD,
  OrcadTerminalCensusParamsSchema,
  type OrcadTerminalCensus
} from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

const UNVERIFIABLE: OrcadTerminalCensus = {
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null
}

export const ORCAD_TERMINAL_CENSUS_METHODS = [
  defineMethod({
    name: ORCAD_TERMINAL_CENSUS_METHOD,
    permission: 'host-admin',
    share: 'not-shared',
    params: OrcadTerminalCensusParamsSchema,
    handler: async (params, { runtime }) => {
      if (params.closeAdmissionForMs === undefined) {
        return withChatSessions(await countTerminals(params, runtime))
      }
      // Before counting: a terminal admitted after the count would die with the stop, uncounted.
      const drained = await runtime.terminalUpdateAdmission.closeAndCount(
        { durationMs: params.closeAdmissionForMs, fenceId: params.admissionFenceId },
        async () => withChatSessions(await countTerminals(params, runtime))
      )
      return drained.settled
        ? { ...drained.value, admissionClosedUntil: drained.closedUntil }
        : { ...UNVERIFIABLE, inProcessSessions: null, admissionClosedUntil: drained.closedUntil }
    }
  })
]

function withChatSessions(census: OrcadTerminalCensus): OrcadTerminalCensus {
  let chatSessions: number | null = null
  try {
    const host = getStructuredAgentSessionHost()
    chatSessions = host?.chatSessionCount() ?? 0
    // Report only the count. A start in flight can still change who owns the provider.
    const chatsStoppedByQuit =
      host && host.startingSessionIds().length > 0
        ? null
        : (host?.reads.agentsStoppedByQuit().length ?? 0)
    return { ...census, chatSessions, chatsStoppedByQuit }
  } catch {
    return { ...census, chatSessions, chatsStoppedByQuit: null }
  }
}

async function countTerminals(
  params: z.infer<typeof OrcadTerminalCensusParamsSchema>,
  runtime: Pick<OrcaRuntimeService, 'releaseFinishedAutomationRunTerminals'>
): Promise<OrcadTerminalCensus> {
  // Import lazily: daemon modules install xterm's global window and must not contaminate every dispatcher process.
  const { collectOrcadTerminalCensus } =
    await import('../../../../orcad/diagnostics/orcad-terminal-census')
  if (!params.releaseFinishedAutomationTerminals) {
    return collectOrcadTerminalCensus(params.activatedAt)
  }
  const before = await collectOrcadTerminalCensus(params.activatedAt)
  const released = await runtime.releaseFinishedAutomationRunTerminals()
  return settledCensus(
    () => collectOrcadTerminalCensus(params.activatedAt),
    before.liveSessions === null ? null : before.liveSessions - released
  )
}

/** Closed sessions leave the daemon a moment after the close; wait briefly for the count to drop. */
async function settledCensus(
  collect: () => Promise<OrcadTerminalCensus>,
  expectedAtMost: number | null
): Promise<OrcadTerminalCensus> {
  let census = await collect()
  for (let attempt = 0; attempt < 15 && expectedAtMost !== null; attempt += 1) {
    if (census.liveSessions === null || census.liveSessions <= expectedAtMost) {
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
    census = await collect()
  }
  return census
}
