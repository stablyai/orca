import { afterEach, expect, it } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ManagedDataAccountService } from './service'
import { captureMistralVibeCredentials } from './mistral-vibe-credentials'
import { parseVibeDotenv, serializeVibeDotenvValue } from './mistral-vibe-dotenv'
import { loadWindowsSecurity } from '../../shared/secure-storage/windows-security-addon'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function fixture(): { root: string; source: string } {
  const root = mkdtempSync(join(tmpdir(), 'orca-vibe-account-'))
  roots.push(root)
  const source = join(root, 'login')
  mkdirSync(source)
  writeFileSync(join(source, 'auth_mechanism.json'), '{"version":1,"mechanism":"api_key"}')
  writeFileSync(join(source, '.env'), 'MISTRAL_API_KEY="test-key"\nUNRELATED_SECRET=do-not-copy\n')
  writeFileSync(join(source, 'conversation.json'), 'do-not-copy')
  return { root, source }
}

it('keeps saved credentials isolated, pins the original account, and restores the caller without serializing its key', async () => {
  const { root, source } = fixture()
  writeFileSync(
    join(source, '.env'),
    'MISTRAL_API_KEY=\u0085test-key\u001f# ignored\n\ufeffMISTRAL_API_KEY=other\nUNRELATED_SECRET=do-not-copy\n'
  )
  const service = new ManagedDataAccountService(join(root, 'accounts'))
  const first = (await service.add('mistral-vibe', source, 'First')).activeAccountId!
  const selected = service.launchEnvironment('mistral-vibe')
  expect(selected).toEqual({
    VIBE_HOME: join(root, 'accounts', 'mistral-vibe', first, 'data'),
    VIBE_TOKEN_STORE: 'file',
    VIBE_TEST_DISABLE_KEYRING: '1',
    MISTRAL_API_KEY: ''
  })
  expect(readdirSync(selected.VIBE_HOME).sort()).toEqual(['.env', 'auth_mechanism.json'])
  expect(readFileSync(join(selected.VIBE_HOME, '.env'), 'utf8')).toBe(
    "MISTRAL_API_KEY='test-key'\n"
  )
  if (process.platform === 'win32') {
    const security = loadWindowsSecurity()
    if ('error' in security) {
      throw new Error(security.error)
    }
    const allowed = new Set(['S-1-5-18', 'S-1-5-32-544', security.userSid])
    for (const name of ['', '.env', 'auth_mechanism.json']) {
      const dacl = security.addon.getDaclAces(join(selected.VIBE_HOME, name))
      expect(dacl?.protected).toBe(true)
      const principals = dacl?.aces.map((ace) => ace.sid)
      expect(principals).toContain(security.userSid)
      expect(principals?.every((sid) => sid !== null && allowed.has(sid))).toBe(true)
    }
  } else {
    expect(statSync(selected.VIBE_HOME).mode & 0o777).toBe(0o700)
    expect(statSync(join(selected.VIBE_HOME, '.env')).mode & 0o777).toBe(0o600)
  }
  const env: Record<string, string> = {
    VIBE_HOME: join(root, 'system'),
    VIBE_TOKEN_STORE: 'keyring',
    MISTRAL_API_KEY: 'caller-secret'
  }
  const original = { ...env }
  service.captureOriginalEnvironment(env, selected)
  expect(env.ORCA_DATA_ACCOUNT_ORIGINAL_ENV).not.toContain('caller-secret')
  Object.assign(env, selected, {
    ORCA_DATA_ACCOUNT_PROVIDER: 'mistral-vibe',
    ORCA_DATA_ACCOUNT_DATA_HOME: selected.VIBE_HOME
  })
  service.restoreOriginalEnvironment(env)
  expect(env).toEqual(original)
  await service.add('mistral-vibe', source, 'Second')
  expect(service.environmentForHome('mistral-vibe', selected.VIBE_HOME)).toEqual(selected)
  await service.remove('mistral-vibe', first)
  expect(() => service.environmentForHome('mistral-vibe', selected.VIBE_HOME)).toThrow(
    'Managed account not found'
  )
  expect(readFileSync(join(source, '.env'), 'utf8')).toContain('UNRELATED_SECRET=do-not-copy')
})

it('publishes exactly one login when two captures target the same private directory', async () => {
  const first = fixture()
  const second = fixture()
  const destination = join(first.root, 'copy')
  const keys = ['first-key', 'second-key']
  const results = await Promise.allSettled(
    [first, second].map(({ source }, index) => {
      writeFileSync(join(source, '.env'), `MISTRAL_API_KEY=${keys[index]}\n`)
      return captureMistralVibeCredentials(source, destination)
    })
  )
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
  const winner = results.findIndex((result) => result.status === 'fulfilled')
  const path = join(destination, '.env')
  expect(readFileSync(path, 'utf8')).toBe(`MISTRAL_API_KEY='${keys[winner]}'\n`)
  expect(statSync(path).nlink).toBe(1)
  expect(readdirSync(destination).sort()).toEqual(['.env', 'auth_mechanism.json'])
})

it('rejects symlinked credentials and never includes malformed tokens in errors', async () => {
  const { root, source } = fixture()
  if (process.platform !== 'win32') {
    const outside = join(root, 'outside.env')
    writeFileSync(outside, 'MISTRAL_API_KEY=outside-test-key\n')
    rmSync(join(source, '.env'))
    symlinkSync(outside, join(source, '.env'))
    await expect(captureMistralVibeCredentials(source, join(root, 'copy'))).rejects.toThrow(
      'Vibe login did not save supported credentials'
    )
    rmSync(join(source, '.env'))
  }
  writeFileSync(join(source, 'auth_mechanism.json'), '{"mechanism":"oidc"}')
  writeFileSync(join(source, 'oidc_tokens.json'), '{"secret":"never-print-this"}')
  await expect(captureMistralVibeCredentials(source, join(root, 'copy'))).rejects.toThrow(
    /^Vibe login did not save supported credentials\. Run setup again\.$/
  )
})

it('rolls back an account addition if the credential file exceeds the read limit', async () => {
  const { root, source } = fixture()
  writeFileSync(join(source, '.env'), `MISTRAL_API_KEY=${'x'.repeat(1024 * 1024)}`)
  const accounts = join(root, 'accounts')
  const service = new ManagedDataAccountService(accounts)
  await expect(service.add('mistral-vibe', source, 'Oversize')).rejects.toThrow(
    /^Vibe login did not save supported credentials\. Run setup again\.$/
  )
  expect(service.list('mistral-vibe')).toEqual({ accounts: [], activeAccountId: null })
  expect(readdirSync(join(accounts, 'mistral-vibe'))).toEqual([])
})

it('preserves the OIDC token store envelope and refresh token', async () => {
  const { root, source } = fixture()
  writeFileSync(join(source, 'auth_mechanism.json'), '{"mechanism":"oidc"}')
  const content = JSON.stringify({
    version: 1,
    entries: {
      'cli-oidc:v1:tokens': JSON.stringify({
        version: 1,
        issuer: 'https://auth.example.test',
        client_id: 'vibe-cli',
        audience: 'vibe',
        subject: 'test-user',
        access_token: 'test-access',
        refresh_token: 'test-refresh',
        id_token: 'test-id',
        expires_at: 2000000000
      })
    }
  })
  writeFileSync(join(source, 'oidc_tokens.json'), content)
  await captureMistralVibeCredentials(source, join(root, 'copy'))
  expect(readFileSync(join(root, 'copy', 'oidc_tokens.json'), 'utf8')).toBe(content)
  expect(readdirSync(join(root, 'copy')).sort()).toEqual([
    'auth_mechanism.json',
    'oidc_tokens.json'
  ])
})

it('copies only Vibe proxy settings beside either login and reads them back unchanged', async () => {
  const { root, source } = fixture()
  const proxy = "http://user:p'a\\ss#1@proxy.test:8080"
  writeFileSync(
    join(source, '.env'),
    [
      'MISTRAL_API_KEY="test-key"',
      `HTTPS_PROXY='${proxy.replace(/[\\']/g, (char) => `\\${char}`)}'`,
      'export NO_PROXY=localhost,.internal # comment',
      'HTTP_PROXY=',
      'https_proxy=http://lowercase.test',
      'MULTI="line one',
      'HTTP_PROXY=http://inside-quoted-value.test"',
      'UNRELATED_SECRET=do-not-copy'
    ].join('\n')
  )
  await captureMistralVibeCredentials(source, join(root, 'key'))
  const copied = readFileSync(join(root, 'key', '.env'), 'utf8')
  expect(copied).not.toContain('do-not-copy')
  expect(copied).not.toContain('inside-quoted-value')
  expect([...parseVibeDotenv(copied)]).toEqual([
    ['MISTRAL_API_KEY', 'test-key'],
    ['HTTPS_PROXY', proxy],
    ['NO_PROXY', 'localhost,.internal']
  ])

  writeFileSync(join(source, 'auth_mechanism.json'), '{"mechanism":"oidc"}')
  writeFileSync(
    join(source, 'oidc_tokens.json'),
    JSON.stringify({
      version: 1,
      entries: {
        'cli-oidc:v1:tokens': JSON.stringify({
          version: 1,
          issuer: 'https://auth.example.test',
          client_id: 'vibe-cli',
          audience: 'vibe',
          subject: 'test-user',
          access_token: 'test-access',
          refresh_token: null,
          id_token: 'test-id',
          expires_at: 2000000000
        })
      }
    })
  )
  await captureMistralVibeCredentials(source, join(root, 'oidc'))
  expect([...parseVibeDotenv(readFileSync(join(root, 'oidc', '.env'), 'utf8'))]).toEqual([
    ['HTTPS_PROXY', proxy],
    ['NO_PROXY', 'localhost,.internal']
  ])

  writeFileSync(join(source, '.env'), 'HTTPS_PROXY=proxy.test:8080?token=never-print-this\n')
  const refused = captureMistralVibeCredentials(source, join(root, 'bad'))
  await expect(refused).rejects.toThrow(/^Vibe setup saved HTTPS_PROXY in a form/)
  await expect(refused).rejects.not.toThrow(/never-print-this/)
})

it('serializes only values python-dotenv reads back unchanged', () => {
  for (const value of [
    'plain',
    "it's",
    'http://proxy.test/path\\',
    "\\'",
    'a"b # c',
    '${open',
    'ünï'
  ]) {
    const text = `HTTP_PROXY=${serializeVibeDotenvValue(value)}\nHTTPS_PROXY='https://secure.test/'\n`
    expect([...parseVibeDotenv(text)]).toEqual([
      ['HTTP_PROXY', value],
      ['HTTPS_PROXY', 'https://secure.test/']
    ])
  }
  for (const value of ['line\nbreak', 'tab\t', '${HOME}', 'x${A:-b}y', '${A:x${B}', 'a # b\\']) {
    expect(serializeVibeDotenvValue(value)).toBeNull()
  }
})
