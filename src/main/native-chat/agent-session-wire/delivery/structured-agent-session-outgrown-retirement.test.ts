import { afterEach, expect, it } from 'vitest'
import { installClaudeWorkspaceBindingLookup } from '../../../claude-accounts/selection/claude-workspace-account-binding'
import { liveAccountPolicy } from './structured-agent-session-outgrown-retirement'

type Args = Parameters<typeof liveAccountPolicy>

afterEach(() => installClaudeWorkspaceBindingLookup(undefined))

const binding = { kind: 'managed', accountId: 'b' } as const

/** The automatic switch left the chat's running account healthy, so it would keep the agent. */
function keepsAgent(record: object = {}): boolean {
  const deps = {
    store: {
      hostId: 'local',
      getRecord: () => ({
        provider: 'claude',
        location: { executionHostId: 'local', wslDistro: null, workspaceId: 'repo::/work' },
        ...record
      })
    },
    usageLimitAutoContinue: {
      automaticSwitchAdapters: new Map([['claude', { liveAccount: () => 'healthy' }]])
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the policy reads only these members.
  const args = [deps, 's1', { fence: 1 }] as unknown as Args
  return liveAccountPolicy(...args)?.keepChild === true
}

it('keeps an agent on its account after an automatic switch only where no account was chosen', () => {
  expect(keepsAgent()).toBe(true)
  expect(keepsAgent({ claudeAccount: binding })).toBe(false)
  expect(keepsAgent({ claudeAccountRepick: 1 })).toBe(false)

  installClaudeWorkspaceBindingLookup({
    getRepo: () => ({ claudeAccount: binding }),
    getFolderWorkspace: () => undefined,
    getProjectGroups: () => []
  })
  expect(keepsAgent()).toBe(false)
})
