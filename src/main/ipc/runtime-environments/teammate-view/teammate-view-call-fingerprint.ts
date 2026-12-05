// Translates view-channel call params from the window's person workspace key to the Home and
// re-signs valid K-keyed agentSession create/attach fingerprints so mismatch refusals still hold.
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import {
  AttachParams,
  CreateIntentParams
} from '../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import type { PersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { viewParamsToHome } from '../../../bots/team-share/teammate-view-caller'
import { attachFingerprintFields } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { structuredAgentSessionCreateIntentFingerprint } from '../../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create-intent'

/** Translates a view call's workspace fields to the Home, re-signing a valid K-keyed fingerprint. */
export function viewCallParamsToHome(
  method: string,
  params: unknown,
  key: PersonWorkspaceKey
): unknown {
  const swapped = viewParamsToHome(params, key)
  if (swapped === params) {
    return swapped
  }
  if (method === 'agentSession.create') {
    const before = CreateIntentParams.safeParse(params)
    const after = CreateIntentParams.safeParse(swapped)
    if (before.success && after.success) {
      return withSwappedFingerprint(
        swapped,
        before.data.envelope.payloadFingerprint,
        structuredAgentSessionCreateIntentFingerprint(before.data),
        structuredAgentSessionCreateIntentFingerprint(after.data)
      )
    }
  }
  if (method === 'agentSession.create' || method === 'agentSession.ensure') {
    const before = AttachParams.safeParse(params)
    const after = AttachParams.safeParse(swapped)
    if (before.success && after.success) {
      return withSwappedFingerprint(
        swapped,
        before.data.envelope.payloadFingerprint,
        attachPayloadFingerprint(before.data),
        attachPayloadFingerprint(after.data)
      )
    }
  }
  return swapped
}

function attachPayloadFingerprint(params: Parameters<typeof attachFingerprintFields>[0]): string {
  return computeAgentSessionPayloadFingerprint({
    method: 'agentSession.attach',
    sessionId: params.envelope.sessionId,
    fields: attachFingerprintFields(params)
  })
}

function withSwappedFingerprint(
  swapped: unknown,
  incoming: string,
  beforeFingerprint: string,
  afterFingerprint: string
): unknown {
  if (
    typeof swapped !== 'object' ||
    swapped === null ||
    !('envelope' in swapped) ||
    typeof swapped.envelope !== 'object' ||
    swapped.envelope === null
  ) {
    return swapped
  }
  // Re-sign only when the incoming digest matched the K-keyed payload; reject Home-keyed or tampered digests.
  const payloadFingerprint =
    incoming === beforeFingerprint
      ? afterFingerprint
      : incoming === afterFingerprint
        ? afterFingerprint.startsWith('0')
          ? `1${afterFingerprint.slice(1)}`
          : `0${afterFingerprint.slice(1)}`
        : incoming
  return payloadFingerprint === incoming
    ? swapped
    : { ...swapped, envelope: { ...swapped.envelope, payloadFingerprint } }
}
