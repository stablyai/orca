import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BYTE_ORDER_MARK } from '../../../../shared/text/byte-order-mark'
import { readOpenCodeAuthFileGoKey, resolveOpenCodeGoApiKey } from './opencode-go-api-key-source'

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
  vi.stubEnv('XDG_DATA_HOME', root)
  vi.stubEnv('OPENCODE_API_KEY', undefined)
  vi.stubEnv('OPENCODE_AUTH_CONTENT', undefined)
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

it('reads BOM-prefixed OpenCode Go auth.json and OPENCODE_AUTH_CONTENT', async () => {
  mkdirSync(join(root, 'opencode'), { recursive: true })
  writeFileSync(
    join(root, 'opencode', 'auth.json'),
    `${BYTE_ORDER_MARK}${JSON.stringify({ 'opencode-go': { type: 'api', key: 'file-bom-key' } })}`
  )
  expect(readOpenCodeAuthFileGoKey({ XDG_DATA_HOME: root })).toBe('file-bom-key')

  vi.stubEnv(
    'OPENCODE_AUTH_CONTENT',
    `${BYTE_ORDER_MARK}${JSON.stringify({ 'opencode-go': { type: 'api', key: 'inline-bom-key' } })}`
  )
  await expect(resolveOpenCodeGoApiKey({ backend: 'v1' })).resolves.toEqual({
    status: 'found',
    key: 'inline-bom-key',
    tier: 'opencode-auth-content'
  })
})
