import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import { resolveDeclaredCallerParty } from '../../addressing/orchestration-party'
import { OrchestrationError } from '../../orchestration-error'
import { callerDispatch } from '../../transfer/worker-transfer-endpoints'

export type TeammateSender = {
  dispatchId: string
  runId: string
  identity: OrchestrationPartyIdentity
}

/**
 * The worker a teammate mail comes from, as its session or its launch-attested terminal proves it.
 * A declared `from` never names the sender, since another host relays the mail as this worker's;
 * one naming another worker that could send it is refused.
 */
export function authenticatedTeammateSender(
  runtime: OrcaRuntimeService,
  ctx: Pick<RpcContext, 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'>,
  from: string | undefined,
  /** Whether a worker may send this teammate mail; a declared `from` matters only for one. */
  admits: (sender: { dispatchId: string; runId: string }) => boolean
): TeammateSender | null {
  const session = ctx.orchestrationCaller?.kind === 'peer' ? undefined : ctx.orchestrationCaller
  const identity = session ?? attestedTerminalParty(runtime, ctx)
  const sender = identity
    ? callerDispatch(runtime, { orchestrationCaller: session }, identity.address)
    : null
  const declared = from ? callerDispatch(runtime, {}, from) : null
  if (declared && admits(declared) && declared.dispatchId !== sender?.dispatchId) {
    throw new OrchestrationError(
      'consumer_fenced',
      `This caller cannot send teammate mail as ${from}; run the command from that worker's own terminal. Nothing was sent.`,
      { effectsApplied: false }
    )
  }
  return sender && identity && admits(sender) ? { ...sender, identity } : null
}

function attestedTerminalParty(
  runtime: OrcaRuntimeService,
  ctx: Pick<RpcContext, 'orchestrationCompatibilityEvidence'>
): OrchestrationPartyIdentity | null {
  if (!ctx.orchestrationCompatibilityEvidence?.launchToken) {
    return null
  }
  const terminal = runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller(
    ctx.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  return terminal
    ? {
        ...resolveDeclaredCallerParty(
          terminal.terminalHandle,
          runtime.parts.orchestration.getOrchestrationDb()
        ),
        paneKey: terminal.paneKey
      }
    : null
}
