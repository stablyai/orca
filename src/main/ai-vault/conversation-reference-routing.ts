import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import {
  parseConversationReferenceUri,
  ConversationReferenceSchema,
  ConversationReferencePageSchema,
  type ConversationReference,
  type ConversationReferencePage,
  type ConversationReferenceCreate,
  type ConversationReferenceRead,
  type ConversationReferenceRetarget
} from '#shared/conversation-reference'

import type { ConversationReferenceForwardOptions } from '../runtime/construction/runtime-desktop-surface'

export function forwardConversationReference(
  method: 'conversation.read',
  request: ConversationReferenceRead,
  options?: ConversationReferenceForwardOptions
): Promise<ConversationReferencePage>
export function forwardConversationReference(
  method: 'conversation.createReference' | 'conversation.retargetReference',
  request: ConversationReferenceCreate | ConversationReferenceRetarget
): Promise<ConversationReference>
export async function forwardConversationReference(
  method: 'conversation.createReference' | 'conversation.read' | 'conversation.retargetReference',
  request: ConversationReferenceCreate | ConversationReferenceRead | ConversationReferenceRetarget,
  options?: ConversationReferenceForwardOptions
): Promise<unknown> {
  const hostId =
    'source' in request
      ? request.executionHostId
      : parseConversationReferenceUri(request.reference)?.hostId
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    throw new Error(
      'The referenced conversation is not available on this host. Reconnect its source host.'
    )
  }
  const userDataPath = getAppEnvironment().getPath('userData')
  let expectedPairingRevision: number | undefined
  if (options?.ownWslHostsOnly) {
    const { findRelayableEnvironment } =
      await import('../runtime/environments/mobile-relay/relayable-runtime-environments')
    const relayable = await findRelayableEnvironment(userDataPath, host.environmentId).catch(
      () => undefined
    )
    if (relayable?.reach == null) {
      throw new Error('The referenced conversation is not available on this host.')
    }
    expectedPairingRevision =
      relayable.environment.pairingRevision ?? relayable.environment.createdAt
  }
  const { callRuntimeEnvironment } =
    await import('../runtime/environments/requests/runtime-environment-transport-routing')
  const callOptions =
    options?.ownWslHostsOnly || options?.signal
      ? {
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.ownWslHostsOnly
            ? {
                background: true,
                preparation: { wslStart: 'never' as const, background: true }
              }
            : {})
        }
      : undefined
  const response =
    callOptions || expectedPairingRevision !== undefined
      ? await callRuntimeEnvironment(
          userDataPath,
          host.environmentId,
          method,
          method === 'conversation.read' ? { ...request, localOnly: true } : request,
          60_000,
          expectedPairingRevision,
          undefined,
          callOptions
        )
      : await callRuntimeEnvironment(
          userDataPath,
          host.environmentId,
          method,
          method === 'conversation.read' ? { ...request, localOnly: true } : request,
          60_000
        )
  if (!response.ok) {
    throw new Error(
      response.error.code === 'method_not_found'
        ? 'Update the source Orca host to use conversation references.'
        : response.error.message
    )
  }
  if ('reference' in request && !('follow' in request)) {
    const page = ConversationReferencePageSchema.parse(response.result)
    if (page.reference.uri !== request.reference) {
      throw new Error('The source conversation changed.')
    }
    return page
  }
  const reference = ConversationReferenceSchema.parse(response.result)
  if (parseConversationReferenceUri(reference.uri)?.hostId !== hostId) {
    throw new Error('The source host changed.')
  }
  return reference
}
