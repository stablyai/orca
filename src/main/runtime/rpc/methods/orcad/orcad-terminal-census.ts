import type { z } from 'zod'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import type { RuntimeAutomationCommands } from '../../../integrations/automations/runtime-automation-commands'
import { defineMethod } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  ORCAD_TERMINAL_CENSUS_METHOD,
  OrcadTerminalCensusParamsSchema,
  type OrcadTerminalCensus
} from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resumesWorkOnRestart } from '#shared/settings/new-work-pause'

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
    callers: { phone: 'refused', teammate: 'refused' },
    params: OrcadTerminalCensusParamsSchema,
    handler: async (params, { runtime }) => {
      if (params.closeAdmissionForMs === undefined) {
        return withChatSessions(
          runtime,
          await countTerminals(params, runtime),
          params.assessChatRestart ? 'preview' : undefined,
          params.keepRunningTurns
        )
      }
      // Before counting: a terminal admitted after the count would die with the stop, uncounted.
      const drained = await runtime.parts.ptyHost.terminalUpdateAdmission.closeAndCount(
        {
          durationMs: params.closeAdmissionForMs,
          fenceId: params.admissionFenceId,
          pauseChatSends: params.assessChatRestart || params.pauseChatSends
        },
        async (stillFenced, recheckBeforeStop) =>
          withChatSessions(
            runtime,
            await countTerminals(params, runtime),
            params.assessChatRestart && params.closeAdmissionForMs
              ? { stillFenced, recheckBeforeStop }
              : undefined,
            params.keepRunningTurns
          )
      )
      return drained.settled
        ? { ...drained.value, admissionClosedUntil: drained.closedUntil }
        : { ...UNVERIFIABLE, inProcessSessions: null, admissionClosedUntil: drained.closedUntil }
    }
  })
]

async function withChatSessions(
  runtime: OrcaRuntimeService,
  census: OrcadTerminalCensus,
  mode?:
    | 'preview'
    | { stillFenced: () => boolean; recheckBeforeStop: (check: () => boolean) => void },
  keepRunningTurns = false
): Promise<OrcadTerminalCensus> {
  const host = getStructuredAgentSessionHost()
  let active = true
  try {
    if (!mode) {
      return { ...census, chatSessions: host?.chatSessionCount() ?? 0 }
    }
    const stillFenced = mode === 'preview' ? undefined : () => active && mode.stillFenced()
    const resumeEnabled = () =>
      !keepRunningTurns && resumesWorkOnRestart(runtime.parts.host.requireStore().getSettings())
    const assessment = host
      ? await withTimeout(host.assessUpdateChats(stillFenced, resumeEnabled()), 5_000, null)
      : { blockedIds: [], needsRelay: false }
    const chatSessions = host?.chatSessionCount() ?? 0
    if (
      !assessment ||
      host !== getStructuredAgentSessionHost() ||
      (assessment.needsRelay && !census.liveRelays)
    ) {
      return { ...census, chatSessions, updateBlockingChats: null }
    }
    const blockers = assessment.blockedIds
    if (mode !== 'preview') {
      // Providers can wake or ask for approval while the desktop journals the stop.
      mode.recheckBeforeStop(
        () =>
          !blockers.length &&
          host === getStructuredAgentSessionHost() &&
          (assessment.recheckBeforeStop?.(resumeEnabled()) ?? true)
      )
    }
    const title = blockers.length
      ? host?.reads
          .agentsStoppedByQuit()
          .find((chat) => chat.title && blockers.includes(chat.sessionId))?.title
      : null
    return {
      ...census,
      chatSessions,
      updateBlockingChats: blockers.length,
      ...(title ? { firstBlockingChatTitle: title } : {})
    }
  } catch {
    return { ...census, chatSessions: null, updateBlockingChats: mode ? null : undefined }
  } finally {
    // A timed-out request must not start a recovery write probe.
    active = false
  }
}

async function countTerminals(
  params: z.infer<typeof OrcadTerminalCensusParamsSchema>,
  runtime: {
    parts: {
      commands: { automations: Pick<RuntimeAutomationCommands, 'releaseFinishedRunTerminals'> }
    }
  }
): Promise<OrcadTerminalCensus> {
  // Import lazily: daemon modules install xterm's global window and must not contaminate every dispatcher process.
  const { collectOrcadTerminalCensus } =
    await import('../../../../orcad/diagnostics/orcad-terminal-census')
  if (!params.releaseFinishedAutomationTerminals) {
    return collectOrcadTerminalCensus(params.activatedAt)
  }
  const before = await collectOrcadTerminalCensus(params.activatedAt)
  const released = await runtime.parts.commands.automations.releaseFinishedRunTerminals()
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
