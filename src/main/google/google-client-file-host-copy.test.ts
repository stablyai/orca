import { describe, expect, it, vi } from 'vitest'
import { GOOGLE_CREDENTIALS_PAGE } from '../../shared/google/google-client-config'
import { googleSignInScopes } from '../../shared/google/google-scopes'
import { HostCopyError } from '../../shared/host-copy/host-copy-error'

vi.mock('./google-credential-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  saveImportedGoogleClient: vi.fn()
}))

import { parseGoogleClientFile } from './google-client-file'
import { GoogleConnect } from './google-connect'
import { checkGoogleServices } from './google-readiness'

// The English before the refusals were coded, verbatim.
const STEPS = `In Google Cloud Console, open Credentials (${GOOGLE_CREDENTIALS_PAGE}), choose Create credentials › OAuth client ID › Desktop app, then click Download JSON in the "OAuth client created" dialog.`
const installed = (fields: Record<string, unknown>) =>
  JSON.stringify({ installed: { client_id: '123-abc.apps.googleusercontent.com', ...fields } })

const REFUSALS: [string, string, string][] = [
  [
    'x'.repeat(70_000),
    'googleClientFileTooLarge',
    `This file is too large to be a Google client file. ${STEPS}`
  ],
  ['{', 'googleClientFileNotJson', `This isn't a Google client file (it isn't JSON). ${STEPS}`],
  ['[]', 'googleClientFileNotClient', `This isn't a Google client file. ${STEPS}`],
  [
    '{"type":"service_account"}',
    'googleClientFileServiceAccount',
    `This is a service-account key, which can't sign a person in. Choose a Desktop app client instead. ${STEPS}`
  ],
  [
    '{"refresh_token":"r"}',
    'googleClientFileSavedSignIn',
    `This is a saved Google sign-in, not a client file. Don't share it; Quibo signs you in itself. ${STEPS}`
  ],
  [
    '{"web":{}}',
    'googleClientFileWebClient',
    `This is a Web app client. Choose a Desktop app client. ${STEPS}`
  ],
  ['{}', 'googleClientFileNotOAuth', `This isn't a Google OAuth client file. ${STEPS}`],
  [
    installed({}),
    'googleClientFileNoSecret',
    `This Desktop app client file has no client secret. Google includes it only in the file you download right after creating a client. ${STEPS}`
  ],
  [
    installed({ client_secret: 12345 }),
    'googleClientFileDamaged',
    `This Desktop app client file is damaged. ${STEPS}`
  ]
]

describe('Google client file refusals', () => {
  it.each(REFUSALS)('keeps the English and adds its code (%#)', (text, code, english) => {
    expect(parseGoogleClientFile(text)).toEqual({
      ok: false,
      message: english,
      messageCode: code,
      messageParams: { steps: STEPS }
    })
  })

  it('throws the refusal from google.client.import as HostCopyError with the same English', async () => {
    const failure = await new GoogleConnect({ client: () => null })
      .importClient('{"web":{}}')
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(HostCopyError)
    expect(failure).toMatchObject({
      message: `This is a Web app client. Choose a Desktop app client. ${STEPS}`,
      data: { hostCopy: { code: 'googleClientFileWebClient', params: { steps: STEPS } } }
    })
  })
})

describe('Google readiness that could not reach Google', () => {
  it('keeps its English detail and adds detailCode', async () => {
    const services = await checkGoogleServices({
      http: () => Promise.reject(new TypeError('fetch failed')),
      accessToken: 'access',
      grantedScopes: googleSignInScopes(['gmail']),
      choices: ['gmail']
    })
    expect(services[0]).toEqual({
      service: 'gmail',
      state: 'error',
      detail: "Couldn't reach Google.",
      detailCode: 'googleReadinessUnreachable'
    })
  })
})
