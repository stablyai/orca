import type { BackendDocumentBinding } from '#shared/backend/backend-service-contract'
import type { BackendDocumentOperation } from './backend-document-peers'
import type { createBackendTerminalIpcHost } from './backend-terminal-ipc-host'

export type DesktopBackendRuntimeHost = {
  terminal: ReturnType<typeof createBackendTerminalIpcHost>['direct']
  invokeControl(
    method: string,
    params: unknown,
    signal: AbortSignal,
    binding?: BackendDocumentBinding
  ): Promise<unknown>
  invokeDocument: BackendDocumentOperation
}
