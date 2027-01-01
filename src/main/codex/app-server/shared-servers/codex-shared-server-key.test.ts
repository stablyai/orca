import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codexNeedsOwnProviderServer, codexSharedServerSpec } from './codex-shared-server-key'

const VERSION = 'codex-cli 0.167.0'

const launch = (cwd: string, args: string[]) => ({
  command: '/usr/local/bin/codex',
  args: [...args, 'app-server'],
  cwd,
  env: { CODEX_HOME: '/home/a/.codex' }
})

describe('shared Codex server key', () => {
  it('keeps cached API credentials out of new chats after a key rotation', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-shared-api-key-'))
    const chat = { ...launch('/repo', []), env: { CODEX_HOME: home } }
    const spec = () => codexSharedServerSpec(chat, [], VERSION)
    try {
      await writeFile(join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'fake-first' }))
      const first = await spec()
      // A second chat on the same legacy server would hold the first chat's writer after rotation.
      const legacy = { ...chat, codexVersion: '0.153.0' }
      expect(await codexNeedsOwnProviderServer(legacy)).toBe(true)
      expect(await codexNeedsOwnProviderServer({ ...chat, codexVersion: VERSION })).toBe(false)
      expect(
        await codexNeedsOwnProviderServer({
          ...chat,
          args: ['-c', 'thread_unload_delay_secs=30', 'app-server'],
          codexVersion: VERSION
        })
      ).toBe(true)
      await writeFile(join(home, 'config.toml'), '[projects.example]\ntrust_level = "trusted"')
      expect((await spec()).key).toBe(first.key)
      await writeFile(join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'fake-other' }))
      expect((await spec()).key).not.toBe(first.key)
      // A custom thread can already own a writer while auth.json is being replaced.
      await writeFile(join(home, 'auth.json'), '{}')
      const provider =
        '[model_providers.custom]\nbase_url = "https://example.invalid/v1"\nrequires_openai_auth = true'
      await writeFile(join(home, 'config.toml'), `model_provider = "custom"\n${provider}`)
      expect(await codexNeedsOwnProviderServer(legacy)).toBe(true)
      await writeFile(join(home, 'config.toml'), provider)
      expect(await codexNeedsOwnProviderServer(legacy)).toBe(false)
      expect(await codexNeedsOwnProviderServer({ ...legacy, resumeThreadId: 'saved' })).toBe(true)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('starts a new server for another login in the same home, not for its refreshed tokens', async () => {
    const home = await mkdtemp(join(tmpdir(), 'codex-shared-login-'))
    const keyFor = async (
      accountId: string,
      email: string,
      plan: string,
      accessToken: string,
      version = VERSION
    ) => {
      const claims = { email, 'https://api.openai.com/auth': { chatgpt_plan_type: plan } }
      const idToken = `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${accessToken}`
      await writeFile(
        join(home, 'auth.json'),
        JSON.stringify({
          tokens: { id_token: idToken, access_token: accessToken, account_id: accountId }
        })
      )
      const env = { CODEX_HOME: home }
      return (await codexSharedServerSpec({ ...launch('/repo', []), env }, [], version)).key
    }
    try {
      const first = await keyFor('acct-a', 'a@example.com', 'plus', 'token-1')
      expect(await keyFor('acct-a', 'a@example.com', 'pro', 'token-2')).toBe(first)
      expect(await keyFor('acct-b', 'a@example.com', 'plus', 'token-3')).not.toBe(first)
      // Members of one team workspace share its account id.
      expect(await keyFor('acct-a', 'b@example.com', 'plus', 'token-4')).not.toBe(first)
      // Before 0.154 the old server keeps a released thread's writer lock for 30 minutes.
      const older = await keyFor('acct-a', 'a@example.com', 'plus', 'token-5', '0.153.0')
      expect(await keyFor('acct-b', 'a@example.com', 'plus', 'token-6', '0.153.0')).toBe(older)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})
