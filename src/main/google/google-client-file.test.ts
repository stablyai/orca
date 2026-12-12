import { describe, expect, it } from 'vitest'
import { googleClientFile, parseGoogleClientFile } from './google-client-file'
import { exchangeGoogleCode } from './google-token-endpoint'

// Google's current shape for a Desktop app client: no client_secret field at all.
const SECRETLESS_CLIENT = {
  installed: {
    client_id: '1234-abc.apps.googleusercontent.com',
    project_id: 'my-project',
    auth_uri: 'https://accounts.google.com/o/oauth2/auth',
    token_uri: 'https://oauth2.googleapis.com/token',
    auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
    redirect_uris: ['http://localhost']
  }
}

describe('parseGoogleClientFile', () => {
  it('accepts a Desktop client file that has no client secret', () => {
    const parsed = parseGoogleClientFile(JSON.stringify(SECRETLESS_CLIENT))
    expect(parsed).toEqual({
      ok: true,
      clientId: '1234-abc.apps.googleusercontent.com',
      projectId: 'my-project'
    })
  })

  it('still refuses a file whose client id is not a Google client id', () => {
    const wrongId = {
      installed: { ...SECRETLESS_CLIENT.installed, client_id: 'not-a-client-id' }
    }
    const parsed = parseGoogleClientFile(JSON.stringify(wrongId))
    expect(parsed.ok).toBe(false)
    expect(parsed.ok ? '' : parsed.message).toContain('missing its client id')
  })

  it('round-trips an export of a secret-less client without inventing a secret', () => {
    const text = googleClientFile({ clientId: '1234-abc.apps.googleusercontent.com' })
    expect(JSON.parse(text).installed).not.toHaveProperty('client_secret')
    expect(parseGoogleClientFile(text)).toEqual({
      ok: true,
      clientId: '1234-abc.apps.googleusercontent.com'
    })
  })
})

describe('exchangeGoogleCode', () => {
  const tokens = { access_token: 'access', expires_in: 3600 }

  it('leaves client_secret out of the exchange for a public client', async () => {
    let form: Record<string, string> = {}
    await exchangeGoogleCode(
      async (_url, init) => {
        form = Object.fromEntries(new URLSearchParams(String(init?.body)))
        return Response.json(tokens)
      },
      { clientId: '1234-abc.apps.googleusercontent.com' },
      { code: 'code', codeVerifier: 'verifier', redirectUri: 'http://127.0.0.1:9/cb' }
    )
    expect(form.client_id).toBe('1234-abc.apps.googleusercontent.com')
    expect(form.code_verifier).toBe('verifier')
    expect(form).not.toHaveProperty('client_secret')
  })

  it('keeps sending the secret for a client that still has one', async () => {
    let form: Record<string, string> = {}
    await exchangeGoogleCode(
      async (_url, init) => {
        form = Object.fromEntries(new URLSearchParams(String(init?.body)))
        return Response.json(tokens)
      },
      { clientId: '1234-abc.apps.googleusercontent.com', clientSecret: 'secret' },
      { code: 'code', codeVerifier: 'verifier', redirectUri: 'http://127.0.0.1:9/cb' }
    )
    expect(form.client_secret).toBe('secret')
  })
})
