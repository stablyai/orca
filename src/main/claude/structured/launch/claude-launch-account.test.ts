import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import {
  claudeProfileMarkerPath,
  describeClaudeProfile
} from '../../../claude-accounts/profiles/claude-profile-paths'
import { claudeAccountRecipeSchema } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { claudeLaunchAccountFor, prepareClaudeLaunchAccount } from './claude-launch-account'

let root: string

const account = (id: string) => ({
  id,
  email: `${id}@example.com`,
  managedAuthPath: join(root, id),
  authMethod: 'subscription-oauth' as const,
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})

function makeRouter(selected: string): ClaudeProfileRouter {
  return new ClaudeProfileRouter({
    dataRoot: root,
    userHome: join(root, 'home'),
    env: {},
    getSettings: () => ({
      claudeManagedAccounts: [account('a1'), account('a2')],
      activeClaudeManagedAccountId: selected,
      activeClaudeManagedAccountIdsByRuntime: { host: selected, wsl: {} },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the router only reads the outcome
    runSetup: async () => ({ outcome: 'prepared', warnings: [] }) as never
  })
}

function prepareFolder(id: string): void {
  const profile = describeClaudeProfile(root, id, { executionHostId: 'local', runtime: 'host' })
  mkdirSync(profile.home, { recursive: true })
  writeFileSync(claudeProfileMarkerPath(profile), '{}')
}

describe('prepareClaudeLaunchAccount records who chose the account', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'claude-launch-account-'))
    prepareFolder('a1')
    prepareFolder('a2')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('records the account and its source when one was requested', async () => {
    const recipe = await prepareClaudeLaunchAccount(makeRouter('a2'), {}, join(root, 'record'), {
      kind: 'managed',
      accountId: 'a1',
      source: 'bot'
    })
    expect(recipe).toMatchObject({ route: 'managed', accountId: 'a1', source: 'bot' })
    expect(claudeAccountRecipeSchema.parse(recipe)).toEqual(recipe)
  })

  it('records host when nothing was requested', async () => {
    const recipe = await prepareClaudeLaunchAccount(makeRouter('a2'), {}, join(root, 'record'))
    expect(recipe).toMatchObject({ route: 'managed', accountId: 'a2', source: 'host' })
  })
})

describe('claudeLaunchAccountFor with no router installed', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver below reads no record field
  const record = {} as never

  it('asks the resolver and refuses an explicit account that cannot be resolved', async () => {
    await expect(
      claudeLaunchAccountFor(
        undefined,
        async () => {
          throw new Error('The bot account "gone" matches no saved account')
        },
        record
      )
    ).rejects.toThrow(/matches no saved account/)
  })

  it('records the resolved account as the launch source', async () => {
    const launch = await claudeLaunchAccountFor(
      undefined,
      async () => ({ kind: 'managed', accountId: 'a1', source: 'bot' }),
      record
    )
    expect(await launch.prepare({}, '/record')).toMatchObject({ route: 'system', source: 'bot' })
  })
})
