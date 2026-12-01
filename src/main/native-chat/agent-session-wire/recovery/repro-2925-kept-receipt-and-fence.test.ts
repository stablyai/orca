// REPRO ONLY (item 2925, D3 characterization): not for merge as-is. Each test pins today's
// (baseline e5b903f208368) behavior; the PR 1 fix flips the marked assertion.
import { expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionScopeKey } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  acquiredAgentSessionAccount,
  withAcquiredAgentSessionAccount
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { retireOutgrownStructuredAgentSessionChild } from './structured-agent-session-outgrown-child'

vi.mock('../../../provider-relay/app-provider-relays', () => ({
  keptRunningProviderRelayPid: vi.fn(() => 26845),
  keptProviderRelaySpawnToken: vi.fn(() => null)
}))
// The real definition pulls the CLI process host; the lookup reads only this variable name.
vi.mock('../../../claude/structured/claude-structured-agent-definition', () => ({
  CLAUDE_STRUCTURED_AGENT: { accountHomeVariable: 'CLAUDE_CONFIG_DIR' }
}))

const HOME_A = '/profiles/c2359939/home'
const HOME_B = '/profiles/b46ae2d8/home'
const KEPT_PROCESS = {
  hostId: 'local',
  pid: 26845,
  processStartTimeMs: 1_795_929_586_000,
  spawnToken: 'spawn-original'
}
const location = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'ws::/repo',
  workspaceKind: 'git-worktree'
}

function keptRecord(spawnToken: string, recipeHome: string, accountId: string): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: receipt helpers read only these fields
  return {
    sessionId: 'chat',
    provider: 'claude',
    location,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: HOME_A },
    providerHandleChain: [],
    lease: {
      runtimeFence: 46,
      claimStatus: 'live',
      ownerProcess: { ...KEPT_PROCESS, spawnToken }
    },
    acquiredAccount: {
      version: 1,
      hostId: 'local',
      sessionId: 'chat',
      scope: agentSessionScopeKey(location as AgentSessionRecord['location']),
      context: null,
      fence: 46,
      observedThroughFence: 46,
      generation: 'gen-original',
      spawnToken,
      recipe: { route: 'managed', accountId, home: recipeHome }
    }
  } as unknown as AgentSessionRecord
}

it('R3a: a re-proof of the same kept process replaces its receipt with the selected route', () => {
  const record = keptRecord('spawn-original', HOME_A, 'c2359939')
  // What publication sends after `prepareClaudeLaunchAccount` picked the current selection (B).
  const next = withAcquiredAgentSessionAccount(record, {
    generation: 'gen-reattach',
    recipe: { route: 'managed', accountId: 'b46ae2d8', home: HOME_B }
  })
  const receipt = acquiredAgentSessionAccount(next)
  // BASELINE: the kept process (still A) now carries B's receipt. PR 1 flips this to HOME_A.
  expect(receipt?.recipe.home).toBe(HOME_B)
  expect(receipt?.spawnToken).toBe('spawn-original')
})

it('R3b: with no readable relay token, the kept-home lookup trusts any receipt', async () => {
  const { keptClaudeAgentAccountHome } =
    await import('../../../claude/relay/claude-kept-agent-account')
  const polluted = keptRecord('spawn-original', HOME_B, 'b46ae2d8')
  // BASELINE: a null daemon token cannot contradict a polluted B receipt, so B is returned.
  // PR 1: null token yields "unbound" (suspect) instead of a home.
  expect(keptClaudeAgentAccountHome(polluted)?.path).toBe(HOME_B)
})

it('R4: a failed stop of an outgrown child is swallowed and leaves it open for input', async () => {
  const child = {
    phase: 'ready',
    fence: 46,
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: HOME_A },
    permissionMode: 'full-access'
  }
  const warn = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement reads only these fields
  const session = {
    child,
    operationalRevision: 1,
    journal: {
      reads: { outgrownChild: async () => ({ signedOut: false, nextMessage: null }) },
      cursor: () => null,
      physicalCursor: () => null
    }
  } as unknown as Parameters<typeof retireOutgrownStructuredAgentSessionChild>[1]
  type Deps = Parameters<typeof retireOutgrownStructuredAgentSessionChild>[2]
  await retireOutgrownStructuredAgentSessionChild('chat', session, {
    work: {
      currentWork: async () => null,
      childWork: () => [],
      childWorkOpen: () => false,
      hasOpenDispatch: () => false,
      providerHoldsDispatch: () => false
    },
    launchPermission: async () => 'full-access',
    launchAccountHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: HOME_B }),
    launchAccountKey: () => null,
    stopAgent: async () => {
      throw new Error('stop failed')
    },
    logger: { warn } as unknown as Deps['logger']
  })
  // BASELINE: resolves, logs, and the A child is not closing, so the next admission can write to it.
  // PR 1: admission returns acquire/account until exit proof; zero writes to A.
  expect(warn).toHaveBeenCalledWith(
    'replacing an outgrown agent failed',
    expect.objectContaining({ sessionId: 'chat' })
  )
  expect((child as { close?: unknown }).close).toBeUndefined()
})
