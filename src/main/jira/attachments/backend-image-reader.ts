import {
  BACKEND_RUNTIME_JIRA_IMAGE_METHOD,
  BackendRuntimeJiraImageResultSchema,
  type JiraImageGrantSnapshot
} from '../../../shared/backend/backend-runtime-contract'
import type { AttachmentImageBytes } from './image-cache'

const MAX_MIRRORED_GRANTS = 2048
type MirroredGrant = { snapshot: JiraImageGrantSnapshot; incarnation: string | null }

type BackendImageClient = {
  callRuntimeControl(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>
  getIncarnation(): string | null
}

/** Main's copy of backend image grants, handed back only to a later backend incarnation. */
export function createBackendJiraImageReader(backend: BackendImageClient): {
  recordGrants(grants: JiraImageGrantSnapshot[]): void
  read(reference: string, signal?: AbortSignal): Promise<AttachmentImageBytes | null>
  clear(): void
} {
  const attachments = new Map<string, MirroredGrant>()
  const avatars = new Map<string, MirroredGrant>()
  const prune = (mirror: Map<string, MirroredGrant>): void => {
    const now = Date.now()
    for (const [reference, entry] of mirror) {
      if (entry.snapshot.expiresAt <= now) {
        mirror.delete(reference)
      }
    }
    while (mirror.size > MAX_MIRRORED_GRANTS) {
      const oldest = mirror.keys().next().value
      if (oldest === undefined) {
        break
      }
      mirror.delete(oldest)
    }
  }
  return {
    recordGrants(grants) {
      const incarnation = backend.getIncarnation()
      for (const snapshot of grants) {
        const mirror = 'kind' in snapshot.meta ? avatars : attachments
        mirror.delete(snapshot.reference)
        mirror.set(snapshot.reference, { snapshot, incarnation })
      }
      prune(attachments)
      prune(avatars)
    },
    async read(reference, signal) {
      const mirror = avatars.has(reference) ? avatars : attachments
      prune(mirror)
      const entry = mirror.get(reference)
      const incarnation = backend.getIncarnation()
      // A same-incarnation grant the backend revoked or expired must stay revoked.
      const fallback = entry && entry.incarnation !== incarnation ? entry.snapshot : undefined
      const raw = await backend.callRuntimeControl(
        BACKEND_RUNTIME_JIRA_IMAGE_METHOD,
        fallback ? { reference, fallback } : { reference },
        signal
      )
      // The backend that answered is the one that now holds the grant, even if it was still starting.
      if (entry && mirror.get(reference) === entry) {
        entry.incarnation = backend.getIncarnation()
      }
      const result = BackendRuntimeJiraImageResultSchema.parse(raw)
      return (
        result && {
          mimeType: result.mimeType,
          data: Uint8Array.from(Buffer.from(result.dataBase64, 'base64'))
        }
      )
    },
    clear() {
      avatars.clear()
      attachments.clear()
    }
  }
}
