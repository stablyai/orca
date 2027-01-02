import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readPiRadiusCredential, resolvePiAccountDir } from './radius-auth'

const NOW = Date.parse('2026-12-29T12:00:00Z')

let dir = ''

async function writeAuth(value: unknown): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'pi-radius-auth-'))
  await mkdir(join(dir, '.pi', 'agent'), { recursive: true })
  const accountDir = join(dir, '.pi', 'agent')
  await writeFile(join(accountDir, 'auth.json'), JSON.stringify(value))
  return accountDir
}

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('reads the unexpired Radius login Pi saved and keeps its recorded gateway', async () => {
  const accountDir = await writeAuth({
    anthropic: { type: 'oauth', access: 'unrelated', refresh: 'r', expires: NOW + 60_000 },
    radius: {
      type: 'oauth',
      access: 'dummy-radius-access',
      refresh: 'dummy-radius-refresh',
      expires: NOW + 3_600_000,
      scope: 'gateway offline_access',
      gateway: 'https://radius.pi.dev'
    }
  })

  expect(await readPiRadiusCredential(accountDir, { now: NOW, env: {} })).toEqual({
    status: 'ready',
    credential: { access: 'dummy-radius-access', gateway: 'https://radius.pi.dev' }
  })
})

it('never sends a login to a gateway other than the one it was issued for', async () => {
  const accountDir = await writeAuth({
    radius: {
      type: 'oauth',
      access: 'dummy-radius-access',
      refresh: 'dummy-radius-refresh',
      expires: NOW + 3_600_000,
      gateway: 'https://radius.pi.dev'
    }
  })

  expect(
    await readPiRadiusCredential(accountDir, {
      now: NOW,
      env: { PI_RADIUS_GATEWAY: 'https://radius.pi.dev' }
    })
  ).toEqual({
    status: 'ready',
    credential: { access: 'dummy-radius-access', gateway: 'https://radius.pi.dev' }
  })
  expect(
    await readPiRadiusCredential(accountDir, {
      now: NOW,
      env: { PI_RADIUS_GATEWAY: 'https://other-gateway.example' }
    })
  ).toEqual({ status: 'missing', reason: 'gateway-mismatch' })

  const badGateway = await writeAuth({
    radius: {
      type: 'oauth',
      access: 'dummy-radius-access',
      refresh: 'dummy-radius-refresh',
      expires: NOW + 3_600_000,
      gateway: 'not a url'
    }
  })
  expect(await readPiRadiusCredential(badGateway, { now: NOW, env: {} })).toEqual({
    status: 'missing',
    reason: 'invalid'
  })
})

it('treats an expired access token as no sign-in instead of refreshing it', async () => {
  const accountDir = await writeAuth({
    radius: {
      type: 'oauth',
      access: 'dummy-radius-access',
      refresh: 'dummy-radius-refresh',
      expires: NOW,
      gateway: 'https://radius.pi.dev'
    }
  })

  expect(await readPiRadiusCredential(accountDir, { now: NOW, env: {} })).toEqual({
    status: 'missing',
    reason: 'expired'
  })
})

it('rejects non-OAuth and malformed Radius entries', async () => {
  const apiKey = await writeAuth({ radius: { type: 'api_key', key: 'dummy-key' } })
  expect(await readPiRadiusCredential(apiKey, { now: NOW, env: {} })).toEqual({
    status: 'missing',
    reason: 'unsupported-credential'
  })

  const noEntry = await writeAuth({ anthropic: { type: 'oauth', access: 'x', expires: NOW + 1 } })
  expect(await readPiRadiusCredential(noEntry, { now: NOW, env: {} })).toEqual({
    status: 'missing',
    reason: 'no-radius-entry'
  })

  const missingAccess = await writeAuth({
    radius: { type: 'oauth', access: '', refresh: 'r', expires: NOW + 60_000 }
  })
  expect(await readPiRadiusCredential(missingAccess, { now: NOW, env: {} })).toEqual({
    status: 'missing',
    reason: 'invalid'
  })
})

it('resolves PI_CODING_AGENT_DIR only when it is an absolute path', () => {
  const home = join(tmpdir(), 'home')
  expect(resolvePiAccountDir({ PI_CODING_AGENT_DIR: join(home, 'custom-pi') }, home)).toBe(
    join(home, 'custom-pi')
  )
  expect(resolvePiAccountDir({ PI_CODING_AGENT_DIR: 'relative/pi' }, home)).toBe(
    join(home, '.pi', 'agent')
  )
  expect(resolvePiAccountDir({}, home)).toBe(join(home, '.pi', 'agent'))
})
