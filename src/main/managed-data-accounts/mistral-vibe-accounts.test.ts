import { afterEach, expect, it } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ManagedDataAccountService } from './service'
import { captureMistralVibeCredentials } from './mistral-vibe-credentials'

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
    'MISTRAL_API_KEY="test-key"\n'
  )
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

it('rejects symlinked credentials and never includes malformed tokens in errors', () => {
  const { root, source } = fixture()
  if (process.platform !== 'win32') {
    rmSync(join(source, '.env'))
    symlinkSync(join(source, 'conversation.json'), join(source, '.env'))
    expect(() => captureMistralVibeCredentials(source, join(root, 'copy'))).toThrow(
      'Vibe login did not save supported credentials'
    )
  }
  writeFileSync(join(source, 'auth_mechanism.json'), '{"mechanism":"oidc"}')
  writeFileSync(join(source, 'oidc_tokens.json'), '{"secret":"never-print-this"}')
  expect(() => captureMistralVibeCredentials(source, join(root, 'copy'))).toThrow(
    /^Vibe login did not save supported credentials\. Run setup again\.$/
  )
})

it('preserves the OIDC token store envelope and refresh token', () => {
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
  captureMistralVibeCredentials(source, join(root, 'copy'))
  expect(readFileSync(join(root, 'copy', 'oidc_tokens.json'), 'utf8')).toBe(content)
  expect(readdirSync(join(root, 'copy')).sort()).toEqual([
    'auth_mechanism.json',
    'oidc_tokens.json'
  ])
})
