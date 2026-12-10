import {
  BACKEND_RUNTIME_JIRA_IMAGE_METHOD,
  BackendRuntimeJiraImageResultSchema,
  type JiraImageGrantSnapshot
} from '../../../shared/backend/backend-runtime-contract'
import {
  JIRA_IMAGE_MAX_BYTES,
  isJiraImageMimeType
} from '../../../shared/jira/jira-attachment-image'

const MAX_MIRRORED_GRANTS = 2048
const DOWNLOAD_DEADLINE_MS = 30_000
type MirroredGrant = { snapshot: JiraImageGrantSnapshot; incarnation: string | null }

type BackendImageClient = {
  callRuntimeControl(method: string, params: unknown, signal?: AbortSignal): Promise<unknown>
  getIncarnation(): string | null
  fetch(url: string, init: RequestInit): Promise<Response>
}

function limitBytes(maxBytes: number): TransformStream<Uint8Array, Uint8Array> {
  let total = 0
  return new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength
      if (total > maxBytes) {
        controller.error(new Error('Jira image is too large.'))
        return
      }
      controller.enqueue(chunk)
    }
  })
}

/** Main's copy of backend image grants, handed back only to a later backend incarnation. */
export function createBackendJiraImageReader(backend: BackendImageClient): {
  recordGrants(grants: JiraImageGrantSnapshot[]): void
  read(reference: string, signal?: AbortSignal): Promise<Response | null>
  clear(): void
} {
  const mirror = new Map<string, MirroredGrant>()
  const prune = (): void => {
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
        mirror.delete(snapshot.reference)
        mirror.set(snapshot.reference, { snapshot, incarnation })
      }
      prune()
    },
    async read(reference, signal) {
      prune()
      const entry = mirror.get(reference)
      const incarnation = backend.getIncarnation()
      // A same-incarnation grant the backend revoked or expired must stay revoked.
      const fallback = entry && entry.incarnation !== incarnation ? entry.snapshot : undefined
      const raw = await backend.callRuntimeControl(
        BACKEND_RUNTIME_JIRA_IMAGE_METHOD,
        fallback ? { reference, fallback } : { reference },
        signal
      )
      if (entry && mirror.get(reference) === entry) {
        entry.incarnation = incarnation
      }
      const request = BackendRuntimeJiraImageResultSchema.parse(raw)
      if (!request) {
        return null
      }
      const deadline = AbortSignal.timeout(DOWNLOAD_DEADLINE_MS)
      // Chromium owns the download and the bytes stream to the page without buffering in main.
      const response = await backend.fetch(request.url, {
        headers: request.headers,
        redirect: request.redirect,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline
      })
      const reported = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      const mimeType =
        !reported || reported === 'application/octet-stream'
          ? request.mimeType.toLowerCase()
          : reported
      const length = Number(response.headers.get('content-length') ?? Number.NaN)
      if (
        !response.ok ||
        !response.body ||
        !isJiraImageMimeType(mimeType) ||
        length === 0 ||
        length > JIRA_IMAGE_MAX_BYTES
      ) {
        await response.body?.cancel().catch(() => {})
        return null
      }
      return new Response(response.body.pipeThrough(limitBytes(JIRA_IMAGE_MAX_BYTES)), {
        headers: {
          'Content-Type': mimeType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        }
      })
    },
    clear() {
      mirror.clear()
    }
  }
}
