import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import {
  parseConversationReferenceUri,
  ConversationReferenceSchema,
  ConversationReferencePageSchema,
  type ConversationReferenceCreate,
  type ConversationReferenceRead
} from '../../shared/conversation-reference'

import type { ConversationReferenceForwardOptions } from '../runtime/construction/runtime-desktop-surface'

export async function forwardConversationReference(
  method: 'conversation.createReference' | 'conversation.read',
  request: ConversationReferenceCreate | ConversationReferenceRead,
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
  if (options?.ownWslHostsOnly) {
    const { findRelayableEnvironment } =
      await import('../ipc/runtime-environments/mobile-relay/relayable-runtime-environments')
    const relayable = await findRelayableEnvironment(userDataPath, host.environmentId).catch(
      () => undefined
    )
    if (relayable?.reach == null) {
      throw new Error('The referenced conversation is not available on this host.')
    }
  }
  const { callRuntimeEnvironment } =
    await import('../ipc/runtime-environments/requests/runtime-environment-transport-routing')
  const callOptions =
    options?.ownWslHostsOnly || options?.signal
      ? {
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.ownWslHostsOnly ? { preparation: { wslStart: 'never' as const } } : {})
        }
      : undefined
  const response = callOptions
    ? await callRuntimeEnvironment(
        userDataPath,
        host.environmentId,
        method,
        method === 'conversation.read' ? { ...request, localOnly: true } : request,
        60_000,
        undefined,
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
  return method === 'conversation.read'
    ? ConversationReferencePageSchema.parse(response.result)
    : ConversationReferenceSchema.parse(response.result)
}
