import { installDesktopJiraOAuth } from '../jira/oauth-desktop'
import type { JiraOAuthConfig } from '../jira/oauth-environment'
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
  abortSignal: AbortSignal,
  oauth: { profile: string; config: JiraOAuthConfig | null; enabled: () => boolean }
): () => void {
  setJiraFetchTransport(
    createDesktopHttpRelayFetch(
      (method, params, signal) => control.call(method, params, signal),
      DESKTOP_JIRA_HTTP_FETCH_METHOD,
      abortSignal
    )
  )
  const removeOAuth = installDesktopJiraOAuth(
    oauth.profile,
    oauth.config,
    oauth.enabled,
    async (url) => {
      await control.call(
        BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
        { op: 'jiraOAuthOpen', url },
        abortSignal
      )
    },
    abortSignal
  ).catch((error: unknown) => {
    console.error('[jira-oauth] could not start Jira OAuth', error)
    return () => {}
  })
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
    void removeOAuth.then((remove) => remove())
    setAttachmentImageGrantListener(null)
    setJiraFetchTransport(null)
  }
}

/** Serves one orca-jira-image read for main's protocol handler, restoring a prior incarnation's grant. */
export async function readBackendJiraImage(
  params: unknown,
  signal: AbortSignal
): Promise<BackendRuntimeJiraImageResult> {
  const { reference, fallback } = BackendRuntimeJiraImageParamsSchema.parse(params)
  if (fallback?.reference === reference) {
    restoreAttachmentImageGrant(fallback)
  }
  const { readGrantedAttachmentImage } = await import('../jira/attachments/image-read')
  const image = await readGrantedAttachmentImage(reference, signal)
  return (
    image && {
      mimeType: image.mimeType,
      dataBase64: Buffer.from(
        image.data.buffer,
        image.data.byteOffset,
        image.data.byteLength
      ).toString('base64')
    }
  )
}
