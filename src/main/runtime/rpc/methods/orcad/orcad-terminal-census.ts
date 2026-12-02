import type { z } from 'zod'
import { defineMethod } from '../../core'
import type { RpcContext } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  ORCAD_TERMINAL_CENSUS_METHOD,
  OrcadTerminalCensusParamsSchema,
  type OrcadTerminalCensus
} from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  ORCAD_SETTLE_WSL_CHATS_METHOD,
  OrcadWslExplicitStopSchema,
  type OrcadWslExplicitStop
} from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-wsl-explicit-stop'

const SPAWN_SETTLE_MS = 10_000
const UNVERIFIABLE: OrcadTerminalCensus = {
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null
}

export const ORCAD_TERMINAL_CENSUS_METHODS = [
  defineMethod({
    name: ORCAD_SETTLE_WSL_CHATS_METHOD,
    permission: 'host-admin',
    params: OrcadWslExplicitStopSchema,
    handler: async (params, context) => {
      const peers = wslStopPeers(params, context)
      const before = peers()
      if (before?.length !== 0) {
        return { peers: before ?? [], leftover: null }
      }
      const { settleStructuredAgentSessionWslStop } =
        await import('../../../agent-session/lifecycle/structured-agent-session-wsl-stop')
      const leftover = await settleStructuredAgentSessionWslStop(
        context.signal,
        () => peers()?.length === 0,
        params.runtimeId
      )
      return { peers: peers() ?? [], leftover }
    }
  }),
  defineMethod({
    name: ORCAD_TERMINAL_CENSUS_METHOD,
    permission: 'host-admin',
    params: OrcadTerminalCensusParamsSchema,
    handler: async (params, context) => {
      const { runtime } = context
      const peers = params.wslExplicitStop ? wslStopPeers(params.wslExplicitStop, context) : null
      const stillLastDesktop = peers ? () => peers()?.length === 0 : undefined
      // Release still works if another desktop arrived while the fence was held.
      if (
        peers &&
        (!params.admissionFenceId ||
          params.closeAdmissionForMs === undefined ||
          (params.closeAdmissionForMs > 0 && !stillLastDesktop?.()))
      ) {
        return UNVERIFIABLE
      }
      if (params.closeAdmissionForMs === undefined) {
        return withChatSessions(await countTerminals(params, runtime))
      }
      // Before counting: a terminal admitted after the count would die with the stop, uncounted.
      const admission = runtime.terminalUpdateAdmission
      const admissionClosedUntil = admission.close(
        params.closeAdmissionForMs,
        params.admissionFenceId,
        stillLastDesktop
      )
      if (peers && params.closeAdmissionForMs === 0) {
        return { ...UNVERIFIABLE, admissionClosedUntil }
      }
      // A spawn admitted before the close may still be starting; count only once it has.
      if (admissionClosedUntil > 0 && !(await admission.waitForSpawnsToSettle(SPAWN_SETTLE_MS))) {
        // The unsettled spawn may be an in-process terminal, so no count of them holds either.
        return { ...UNVERIFIABLE, inProcessSessions: null, admissionClosedUntil }
      }
      const census = await withChatSessions(await countTerminals(params, runtime))
      if (peers && params.closeAdmissionForMs > 0 && admissionClosedUntil > 0) {
        const { countWslStopOutstandingRelays } =
          await import('../../../agent-session/lifecycle/structured-agent-session-wsl-stop')
        const relays = await countWslStopOutstandingRelays()
        return {
          ...census,
          chatSessions:
            relays === null || census.chatSessions == null || !stillLastDesktop?.()
              ? null
              : census.chatSessions + relays,
          admissionClosedUntil
        }
      }
      return { ...census, admissionClosedUntil }
    }
  })
]

function wslStopPeers(
  params: OrcadWslExplicitStop,
  { peerDesktops, runtime }: Pick<RpcContext, 'peerDesktops' | 'runtime'>
) {
  if (
    !peerDesktops?.isDeclared?.(params.clientInstanceId) ||
    runtime.getRuntimeId() !== params.runtimeId
  ) {
    throw new Error('Orca could not verify the paired WSL server and its other desktops.')
  }
  return () =>
    peerDesktops.isDeclared?.(params.clientInstanceId) ? peerDesktops.list().peers : null
}

/** Chats are not terminals, but their providers run inside orcad and end with its stop. */
async function withChatSessions(census: OrcadTerminalCensus): Promise<OrcadTerminalCensus> {
  let chatSessions: number | null
  try {
    const { wslProviderCloseProofs } =
      await import('../../../../provider-process/wsl-provider-close-proof')
    const proofs = await wslProviderCloseProofs()
    const liveChats = getStructuredAgentSessionHost()?.chatSessionCount() ?? 0
    chatSessions = (await proofs?.hasPending()) ? null : liveChats
  } catch {
    chatSessions = null
  }
  return { ...census, chatSessions }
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
