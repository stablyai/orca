import {
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  isDocumentInvokeChannel,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  isDocumentNotifyChannel
} from '#shared/backend/backend-document-ipc'
import {
  UsageActionSchema,
  UsageProviderSchema,
  type BackendDocumentBinding
} from '#shared/backend/backend-service-contract'

/** Public usage operations are available on every admitted document. */
function isBackendDocumentMethod(method: string): boolean {
  const [provider, action, ...rest] = method.split(':')
  return (
    rest.length === 0 &&
    UsageProviderSchema.safeParse(provider).success &&
    UsageActionSchema.safeParse(action).success
  )
}

export function isValidDocumentIdentity(
  doc: Pick<BackendDocumentBinding, 'role' | 'kind' | 'trust'>
): boolean {
  if (doc.trust === 'full') {
    return (
      doc.role === 'main' &&
      doc.kind !== 'space' &&
      doc.kind !== 'dashboard' &&
      doc.kind !== 'activity'
    )
  }
  if (doc.trust === 'activity') {
    return doc.role === 'main' && doc.kind === 'activity'
  }
  return (
    (doc.role === 'space' && doc.kind === 'space') ||
    (doc.role === 'popout' && doc.kind === 'dashboard')
  )
}

export function documentParams(
  binding: BackendDocumentBinding,
  runtime: boolean,
  method: string,
  params: unknown
): unknown {
  if (
    method !== BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD &&
    method !== BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD
  ) {
    if (isBackendDocumentMethod(method)) {
      return params
    }
    throw new Error('This operation is not available to Orca windows.')
  }
  if (
    runtime &&
    binding.trust === 'full' &&
    binding.documentId &&
    params &&
    typeof params === 'object' &&
    'channel' in params &&
    'args' in params &&
    (method === BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD
      ? isDocumentInvokeChannel(params.channel)
      : isDocumentNotifyChannel(params.channel))
  ) {
    const { windowKey, kind, windowId, webContentsId, documentId } = binding
    return {
      channel: params.channel,
      args: params.args,
      senderId: webContentsId,
      documentId,
      senderWindow: { windowKey, kind, windowId }
    }
  }
  throw new Error('This operation is not available to Orca windows.')
}
