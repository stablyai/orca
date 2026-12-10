import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BackendRuntimeJiraImageParamsSchema,
  type BackendRuntimeJiraImageResult
} from '../../shared/backend/backend-runtime-contract'
import { DESKTOP_JIRA_HTTP_FETCH_METHOD } from '../../shared/backend/desktop-http-contract'
import { setJiraFetchTransport } from '../jira/authenticated-request'
import {
  restoreAttachmentImageGrant,
  setAttachmentImageGrantListener,
  type AttachmentImageGrantSnapshot
} from '../jira/attachments/image-grants'
import { createDesktopHttpRelayFetch } from './desktop-http-relay-client'

/** Sends backend Jira HTTP through main and mirrors image grants to main; returns the cleanup. */
export function installBackendJiraBridge(
  control: Pick<BackendPortRpc, 'call'>,
  abortSignal: AbortSignal
): () => void {
  setJiraFetchTransport(
    createDesktopHttpRelayFetch(
      (method, params, signal) => control.call(method, params, signal),
      DESKTOP_JIRA_HTTP_FETCH_METHOD,
      abortSignal
    )
  )
  let pending: AttachmentImageGrantSnapshot[] | null = null
  setAttachmentImageGrantListener((grant) => {
    if (pending) {
      pending.push(grant)
      return
    }
    pending = [grant]
    queueMicrotask(() => {
      const grants = pending ?? []
      pending = null
      void control
        .call(BACKEND_RUNTIME_CORE_IPC_HOST_METHOD, { op: 'jiraGrant', grants }, abortSignal)
        .catch(() => {})
    })
  })
  return () => {
    setAttachmentImageGrantListener(null)
    setJiraFetchTransport(null)
  }
}

/** Resolves one orca-jira-image read to the download main runs, restoring a prior incarnation's grant. */
export async function resolveBackendJiraImage(
  params: unknown
): Promise<BackendRuntimeJiraImageResult> {
  const { reference, fallback } = BackendRuntimeJiraImageParamsSchema.parse(params)
  if (fallback?.reference === reference) {
    restoreAttachmentImageGrant(fallback)
  }
  const { resolveGrantedAttachmentImageRequest } = await import('../jira/attachments/image-read')
  return resolveGrantedAttachmentImageRequest(reference)
}
