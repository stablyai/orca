import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readClaudeAccountUsage } from './claude-session-account-usage'
import { createClaudeAccountRouting } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { claudeStateFile } from '../../../../../claude-accounts/sign-in/claude-account-folder'
import { foundAgentSessionRecord } from '../../../../agent-session/records/agent-session-record-founding'
import {
  HOST_TEST_SESSION as sessionId,
  HOST_TEST_LOCATION as location
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

afterEach(() => vi.unstubAllEnvs())

it('refuses usage from another login when a saved account uses the system-default folder', async () => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC|CLAUDE)/i.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
  const root = await mkdtemp(join(tmpdir(), 'orca-pinned-usage-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  const accounts = createClaudeAccountRouting().install(root, () => ({
    getRecord: () => null,
    pinLaunchDirectory: async () => {
      throw new Error('unused')
    }
  }))
  try {
    const matching = JSON.stringify({ oauthAccount: { emailAddress: 'b@example.test' } })
    await writeFile(claudeStateFile(undefined, join(root, 'personal')), matching)
    await writeFile(claudeStateFile(accounts.homeA.path), matching)
    const record = foundAgentSessionRecord(
      {
        sessionId,
        location,
        provider: 'claude',
        accountHome: accounts.systemHome,
        claudeAccount: { accountId: 'b' }
      },
      { claimKeyId: 'test-key', now: 1 }
    )
    const settings = {
      claudeOAuthUsageEnabled: false,
      agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: accounts.homeA.path } },
      claudeManagedAccounts: []
    }
    const context = {
      record,
      signal: new AbortController().signal,
      runtime: {
        requireStore: () => ({ getSettings: () => settings }),
        getUsageRateLimits: () => null
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only settings and cached usage are read; network is disabled.
    const request = context as unknown as Parameters<typeof readClaudeAccountUsage>[0]
    expect((await readClaudeAccountUsage(request)).status).toBe('ok')
    await writeFile(
      claudeStateFile(accounts.homeA.path),
      JSON.stringify({ oauthAccount: { emailAddress: 'c@example.test' } })
    )
    expect(await readClaudeAccountUsage(request)).toEqual({ status: 'failed' })
  } finally {
    accounts.uninstall()
    await rm(root, { recursive: true, force: true })
  }
})
