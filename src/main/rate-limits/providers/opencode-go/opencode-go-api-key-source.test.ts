import { mkdtempSync, rmSync } from 'node:fs'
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
