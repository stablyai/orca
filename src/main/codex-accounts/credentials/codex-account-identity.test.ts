import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAccountIdentity } from './codex-account-identity'
import { createCodexCliAccountStatusReader } from './codex-cli-account-status'

const homes: string[] = []
afterEach(() => {
  homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true }))
  vi.unstubAllEnvs()
})

function systemHome(config: string | null): string {
  const home = mkdtempSync(join(tmpdir(), 'codex-system-default-'))
  homes.push(home)
  if (config !== null) {
    writeFileSync(join(home, 'config.toml'), config)
  }
  return home
}

function identityFor(home: string, accountRead: () => Promise<unknown>) {
  return new CodexAccountIdentity(
    (path) => path,
    createCodexCliAccountStatusReader(accountRead),
    () => home
  )
}

const KEYRING = 'cli_auth_credentials_store = "keyring"\n'

describe('Codex system default without auth.json', () => {
  it('asks Codex for a keyring sign-in and reports it as ChatGPT', async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    const accountRead = vi.fn().mockResolvedValue({
      account: { type: 'chatgpt', email: 'dev@example.com', planType: 'plus', workspaceName: null },
      requiresOpenaiAuth: true
    })
    const result = await identityFor(systemHome(KEYRING), accountRead).resolveSystemDefault(null)
    expect(result).toEqual({
      hasAuth: true,
      authKind: 'oauth',
      email: 'dev@example.com',
      providerAccountId: null,
      workspaceLabel: null
    })
  })

  it('reports signed out when Codex has no sign-in in its credential store', async () => {
    vi.stubEnv('OPENAI_API_KEY', '')
    const accountRead = vi.fn().mockResolvedValue({ account: null, requiresOpenaiAuth: true })
    const result = await identityFor(systemHome(KEYRING), accountRead).resolveSystemDefault(null)
    expect(result).toMatchObject({ hasAuth: false, authKind: 'none' })
  })

  it.each([
    ['no config', null],
    ['file storage', 'cli_auth_credentials_store = "file"\n']
  ])('never starts Codex with %s', async (_, config) => {
    vi.stubEnv('OPENAI_API_KEY', '')
    const accountRead = vi.fn()
    const result = await identityFor(systemHome(config), accountRead).resolveSystemDefault(null)
    expect(result).toMatchObject({ hasAuth: false, authKind: 'none' })
    expect(accountRead).not.toHaveBeenCalled()
  })

  it('keeps the last answer when a later Codex read fails, and caches between lists', async () => {
    let now = 0
    const accountRead = vi
      .fn()
      .mockResolvedValueOnce({ account: { type: 'chatgpt', email: 'dev@example.com' } })
      .mockRejectedValueOnce(new Error('codex exited'))
    const read = createCodexCliAccountStatusReader(accountRead, () => now)
    expect((await read())?.authKind).toBe('oauth')
    expect((await read())?.authKind).toBe('oauth')
    expect(accountRead).toHaveBeenCalledTimes(1)
    now = 60_000
    expect((await read())?.authKind).toBe('oauth')
    expect(accountRead).toHaveBeenCalledTimes(2)
  })
})
