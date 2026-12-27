// Google's own client file format, read and written only on the host that keeps the client: what an
// admin downloads (a "Desktop app" client), and what `orca google client export` hands a teammate.
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { hostCopyEnglish, type HostCopyCode } from '../../shared/host-copy/host-copy'
import {
  GOOGLE_CLIENT_FILE_MAX_BYTES,
  GOOGLE_CREDENTIALS_PAGE,
  type GoogleClientConfig
} from '../../shared/google/google-client-config'

// Sent beside each refusal, so its English reads whole; readers put in their own steps.
const DESKTOP_CLIENT_STEPS = hostCopyEnglish('desktopClientSteps', {
  page: GOOGLE_CREDENTIALS_PAGE
})

const InstalledClient = lazyZodSchema(() =>
  z.object({
    client_id: z
      .string()
      .trim()
      .regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, 'bad client id'),
    client_secret: z.string().trim().min(1).max(512),
    project_id: z.string().trim().min(1).max(256).optional()
  })
)

export type ParsedGoogleClient =
  | { ok: true; clientId: string; clientSecret: string; projectId?: string }
  /** `message` is the English; `messageCode` and `messageParams` let a client show it in its own language. */
  | { ok: false; message: string; messageCode: HostCopyCode; messageParams: Record<string, string> }

function refuse(messageCode: HostCopyCode): ParsedGoogleClient {
  const messageParams = { steps: DESKTOP_CLIENT_STEPS }
  return {
    ok: false,
    message: hostCopyEnglish(messageCode, messageParams),
    messageCode,
    messageParams
  }
}

function lacksClientSecret(installed: unknown): boolean {
  if (typeof installed !== 'object' || installed === null) {
    return false
  }
  const secret = 'client_secret' in installed ? installed.client_secret : undefined
  return secret === undefined || (typeof secret === 'string' && secret.trim() === '')
}

/** Reads a client file downloaded from Google, saying what it is instead when it's the wrong kind. */
export function parseGoogleClientFile(text: string): ParsedGoogleClient {
  if (text.length > GOOGLE_CLIENT_FILE_MAX_BYTES) {
    return refuse('googleClientFileTooLarge')
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return refuse('googleClientFileNotJson')
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return refuse('googleClientFileNotClient')
  }
  const type = 'type' in json ? json.type : undefined
  if (type === 'service_account') {
    return refuse('googleClientFileServiceAccount')
  }
  if (type === 'authorized_user' || 'refresh_token' in json || 'access_token' in json) {
    return refuse('googleClientFileSavedSignIn')
  }
  if ('web' in json) {
    return refuse('googleClientFileWebClient')
  }
  if (!('installed' in json)) {
    return refuse('googleClientFileNotOAuth')
  }
  const installed = InstalledClient.safeParse(json.installed)
  if (!installed.success) {
    return refuse(
      lacksClientSecret(json.installed) ? 'googleClientFileNoSecret' : 'googleClientFileDamaged'
    )
  }
  const { client_id: clientId, client_secret: clientSecret, project_id: projectId } = installed.data
  return { ok: true, clientId, clientSecret, ...(projectId ? { projectId } : {}) }
}

/** The client as Google's own Desktop app file, for a teammate to import. */
export function googleClientFile(
  config: Pick<GoogleClientConfig, 'clientId' | 'clientSecret' | 'projectId'>
): string {
  return `${JSON.stringify(
    {
      installed: {
        client_id: config.clientId,
        ...(config.projectId ? { project_id: config.projectId } : {}),
        auth_uri: 'https://accounts.google.com/o/oauth2/auth',
        token_uri: 'https://oauth2.googleapis.com/token',
        client_secret: config.clientSecret,
        redirect_uris: ['http://localhost']
      }
    },
    null,
    2
  )}\n`
}
