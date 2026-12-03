import { afterEach, expect, it, vi } from 'vitest'
import { getGiteaAuthStatus } from './client'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

function authFailure(message: string, httpStatus = 403) {
  vi.stubEnv('ORCA_GITEA_API_BASE_URL', 'https://forge.example')
  vi.stubEnv('ORCA_GITEA_TOKEN', 'fixture-token')
  vi.stubGlobal(
    'fetch',
    async () => new Response(JSON.stringify({ message }), { status: httpStatus })
  )
  return getGiteaAuthStatus()
}

it('reports the required Gitea scope when the configured token cannot read the user', async () => {
  const status = await authFailure(
    'token does not have at least one of required scope(s), required=[read:user], token scope=write:package,write:issue'
  )
  expect(status).toMatchObject({
    authenticated: false,
    authError: 'token does not have at least one of required scope(s), required=[read:user]'
  })
})

it.each([
  'Authorization: Bearer fixture-token',
  'token does not have at least one of required scope(s), required=[read:other-secret]',
  'see https://forge.example?key=fixture-token'
])('keeps unrecognized or sensitive details out of status', async (message) => {
  const status = await authFailure(message)
  expect(status.authenticated).toBe(false)
  expect(status).not.toHaveProperty('authError')
})

it('does not interpret a server outage as a token refusal', async () => {
  expect(await authFailure('invalid token', 503)).not.toHaveProperty('authError')
})
