import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  agentSessionScopeKey,
  type AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import { installClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-router'
import { readClaudeAccountUsage } from './claude-session-account-usage'

const roots: string[] = []

afterEach(() => {
  installClaudeProfileRouter(undefined)
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'claude-usage-copy-'))
  roots.push(root)
  const folder = join(root, 'copy')
  mkdirSync(folder)
  writeFileSync(
    join(folder, '.claude.json'),
    JSON.stringify({ oauthAccount: { emailAddress: 'copy@example.com', accountUuid: 'copy' } })
  )
  const selected = {
    id: 'selected',
    email: 'selected@example.com',
    managedAuthPath: join(root, 'auth'),
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  const copy = (
    slug: string,
    env?: Record<string, string>,
    agent: 'claude' | 'codex' = 'claude'
  ) => ({
    id: `${agent}.${slug}`,
    agent,
    name: slug,
    ...(env ? { env } : {})
  })
  const settings = {
    claudeOAuthUsageEnabled: false,
    claudeManagedAccounts: [selected],
    activeClaudeManagedAccountId: selected.id,
    activeClaudeManagedAccountIdsByRuntime: { host: selected.id, wsl: {} },
    disabledTuiAgents: [],
    agentStatusHooksEnabled: false,
    agentCopies: [
      copy('folder', { CLAUDE_CONFIG_DIR: folder }),
      copy('token', { CLAUDE_CODE_OAUTH_TOKEN: 'copy-fixture' }),
      copy('gateway', { ANTHROPIC_AUTH_TOKEN: 'gateway-fixture' }),
      copy('token-and-gateway', {
        CLAUDE_CODE_OAUTH_TOKEN: 'copy-fixture',
        ANTHROPIC_AUTH_TOKEN: 'gateway-fixture'
      }),
      copy('folder', { CLAUDE_CONFIG_DIR: folder }, 'codex'),
      copy('plain')
    ]
  }
  installClaudeProfileRouter(
    new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: join(root, 'data'),
      userHome: root,
      env: {}
    })
  )
  return (agentCopy: string | undefined, live?: Partial<AgentSessionRecord>) => {
    const atRest = agentSessionLeaseFixture({ claimStatus: 'released', ownerProcess: null })
    const record = { ...agentSessionRecordFixture(atRest), agentCopy, ...live }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader uses only these parts of the host and runtime.
    return readClaudeAccountUsage({
      record,
      host: { deps: { store: { hostId: 'local', getRecord: () => record } } },
      runtime: {
        parts: {
          host: {
            requireStore: () => ({ getSettings: () => settings }),
            accounts: { usageRateLimits: () => undefined }
          }
        }
      },
      signal: new AbortController().signal
    } as never)
  }
}

it('names the login a copy brings, not the selected account', async () => {
  const usage = setup()
  expect(await usage('claude.folder')).toMatchObject({
    account: { kind: 'shared', email: 'copy@example.com' }
  })
  expect(await usage('claude.token')).toMatchObject({
    account: { kind: 'unknown' },
    rateLimits: { status: 'unavailable' }
  })
  expect(await usage('claude.gateway')).toMatchObject({
    account: { kind: 'billing', method: 'apiKey' }
  })
})

it('names the selected account for a copy without a login of its own, and for the agent', async () => {
  const usage = setup()
  const selected = { account: { kind: 'managed', email: 'selected@example.com' } }
  expect(await usage('claude.plain')).toMatchObject(selected)
  expect(await usage('claude.deleted')).toMatchObject(selected)
  expect(await usage(undefined)).toMatchObject(selected)
})

it('keeps naming the account a chat still runs on after its copy got a token', async () => {
  const usage = setup()
  const lease = agentSessionLeaseFixture()
  const process = lease.ownerProcess
  const { sessionId } = agentSessionRecordFixture(lease)
  const live = {
    lease,
    acquiredAccount: {
      version: 1,
      hostId: 'local',
      sessionId,
      scope: agentSessionScopeKey(agentSessionRecordFixture(lease).location),
      context: null,
      fence: lease.runtimeFence,
      observedThroughFence: lease.runtimeFence,
      generation: 'generation-1',
      spawnToken: process?.spawnToken,
      recipe: { route: 'managed', accountId: 'selected', home: '/managed' }
    }
  }
  expect(await usage('claude.token', live)).toMatchObject({
    account: { kind: 'managed', email: 'selected@example.com' }
  })
})

it('names API key billing for a copy that sets a token and a gateway, as Claude uses the gateway', async () => {
  expect(await setup()('claude.token-and-gateway')).toMatchObject({
    account: { kind: 'billing', method: 'apiKey' }
  })
})

it("ignores the login in another agent's copy that a moved chat still carries", async () => {
  expect(await setup()('codex.folder')).toMatchObject({
    account: { kind: 'managed', email: 'selected@example.com' }
  })
})
