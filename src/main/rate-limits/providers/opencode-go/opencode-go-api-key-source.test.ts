import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveOpenCodeGoApiKey } from './opencode-go-api-key-source'

const shell = vi.hoisted((): { cached: NodeJS.ProcessEnv } => ({ cached: {} }))

vi.mock('../../../startup/shell-environment/login-shell-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // Only a cache-only read answers, so waiting on a running capture hangs the test.
  resolveLoginShellEnvironment: (options?: { cachedOnly?: boolean }) =>
    options?.cachedOnly ? Promise.resolve(shell.cached) : new Promise(() => {})
}))
vi.mock('../../../managed-data-accounts/service', () => ({
  getManagedDataAccountService: () => ({
    restoreOriginalEnvironment: () => {},
    launchEnvironment: () => ({})
  })
}))

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-opencode-go-key-'))
  shell.cached = {}
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('XDG_DATA_HOME', root)
  vi.stubEnv('OPENCODE_API_KEY', undefined)
  vi.stubEnv('OPENCODE_AUTH_CONTENT', undefined)
  vi.stubEnv('PI_CODING_AGENT_DIR', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

// #52298: a Finder- or systemd-started host has rc-file exports only in the login-shell capture.
it('fills OPENCODE_API_KEY from the login shell when the process lacks it', async () => {
  shell.cached = { OPENCODE_API_KEY: 'shell-key' }
  await expect(resolveOpenCodeGoApiKey({ backend: 'v1' })).resolves.toEqual({
    status: 'found',
    key: 'shell-key',
    tier: 'environment'
  })
  vi.stubEnv('OPENCODE_API_KEY', '  ')
  await expect(resolveOpenCodeGoApiKey({ backend: 'v1' })).resolves.toMatchObject({
    key: 'shell-key'
  })
  vi.stubEnv('OPENCODE_API_KEY', 'process-key')
  await expect(resolveOpenCodeGoApiKey({ backend: 'v1' })).resolves.toEqual({
    status: 'found',
    key: 'process-key',
    tier: 'environment'
  })
})

it('reads Pi auth from the host home or the Pi directory exported by the login shell', async () => {
  const defaultDir = join(root, '.pi', 'agent')
  const customDir = join(root, 'alternate-pi')
  mkdirSync(defaultDir, { recursive: true })
  mkdirSync(customDir)
  writeFileSync(
    join(defaultDir, 'auth.json'),
    '{"opencode-go":{"type":"api_key","key":" fixture-default-key "}}'
  )
  writeFileSync(
    join(customDir, 'auth.json'),
    '{"opencode-go":{"type":"api_key","key":"fixture-alternate-key"}}'
  )

  await expect(resolveOpenCodeGoApiKey({ backend: 'v1' })).resolves.toEqual({
    status: 'found',
    key: 'fixture-default-key',
    tier: 'pi-auth-file'
  })
  shell.cached = { PI_CODING_AGENT_DIR: '~/alternate-pi' }
  await expect(resolveOpenCodeGoApiKey({ backend: 'v1' })).resolves.toEqual({
    status: 'found',
    key: 'fixture-alternate-key',
    tier: 'pi-auth-file'
  })
  vi.stubEnv('OPENCODE_API_KEY', 'fixture-env-key')
  await expect(resolveOpenCodeGoApiKey({ backend: 'v1' })).resolves.toEqual({
    status: 'found',
    key: 'fixture-env-key',
    tier: 'environment'
  })
})

it('discovers only a literal Go API key in a readable, bounded Pi auth file', async () => {
  const environment = { XDG_DATA_HOME: root, PI_CODING_AGENT_DIR: root }
  const resolve = () => resolveOpenCodeGoApiKey({ environment, backend: 'v1' })
  const authPath = join(root, 'auth.json')
  await expect(resolve()).resolves.toEqual({ status: 'missing' })
  for (const content of [
    '{',
    '{"opencode":{"type":"api_key","key":"fixture-other-provider"}}',
    '{"opencode-go":{"type":"oauth","key":"fixture-oauth"}}',
    '{"opencode-go":{"type":"api_key","key":123}}',
    '{"opencode-go":{"type":"api_key","key":"   "}}',
    '{"opencode-go":{"type":"api_key","key":"!secret-tool"}}',
    '{"opencode-go":{"type":"api_key","key":"$LOCAL_GO_KEY"}}'
  ]) {
    writeFileSync(authPath, content)
    await expect(resolve(), content).resolves.toEqual({ status: 'missing' })
  }
  const valid = '{"opencode-go":{"type":"api_key","key":"fixture-go-key"}}'
  writeFileSync(authPath, valid)
  await expect(resolve()).resolves.toEqual({
    status: 'found',
    key: 'fixture-go-key',
    tier: 'pi-auth-file'
  })
  writeFileSync(authPath, `{"padding":"${'é'.repeat(524_288)}",${valid.slice(1)}`)
  await expect(resolve()).resolves.toEqual({ status: 'missing' })
})
