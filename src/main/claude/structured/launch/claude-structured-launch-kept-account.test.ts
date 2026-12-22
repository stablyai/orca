import { beforeEach, expect, it, vi } from 'vitest'
import type { ClaudeAccountRecipe } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { keptClaudeAgentAccountRecipe } from '../../relay/claude-kept-agent-account'
import { prepareClaudeLaunchAccount } from './claude-launch-account'
import { claudeStructuredLaunchPart } from './claude-structured-launch-resolution'
import { publishKeptClaudeAccount } from '../lifecycle/claude-structured-acquisition-frames'
import { claudeLaunchResumesTranscript } from './claude-structured-launch-home'
import { activeProviderContext } from '../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

// The agent kept running on `work` while Orca was closed; the bot was pinned to `personal` since.
const KEPT: ClaudeAccountRecipe = { route: 'managed', accountId: 'work', home: '/fixture/work' }
const PINNED: ClaudeAccountRecipe = {
  route: 'managed',
  accountId: 'personal',
  home: '/fixture/personal'
}

vi.mock('../../relay/claude-kept-agent-account', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  keptClaudeAgentAccountRecipe: vi.fn()
}))
vi.mock('./claude-launch-account', () => ({
  followsDesktopClaudeSelection: async () => false,
  pinnedLaunchEnvToDelete: () => [],
  prepareClaudeLaunchAccount: vi.fn(async () => PINNED),
  claudeAccountProbe: async () => ({
    command: '/fixture/claude',
    prefixArgs: [],
    cwd: '/',
    env: {}
  })
}))
vi.mock('../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({})
}))
vi.mock('../../../claude-accounts/profiles/routing/claude-account-pins', () => ({
  claudeAccountPinFor: () => 'personal'
}))
vi.mock(
  '../../../../shared/agent-session/conversation-context/agent-session-provider-context',
  () => ({
    activeProviderContext: vi.fn(() => ({ head: null, pendingClear: false, handleChain: [] }))
  })
)
vi.mock('./claude-structured-child-env', () => ({
  resolveClaudeChildEnvSources: async () => ({ command: '/fixture/claude', prefixArgs: [] }),
  claudeChildEnvAsync: async () => ({})
}))
vi.mock('./claude-structured-launch-flags', () => ({
  resolveClaudeLaunchFlags: async () => ({
    thinkingDisplayArgs: {},
    visuals: null,
    refused: { mcpConfig: false, envToDelete: [] }
  })
}))
vi.mock('./claude-bot-session-options', () => ({ claudeBotSessionOptions: async () => ({}) }))
vi.mock('../../configuration/claude-in-chrome-default', () => ({
  claudeInChromeDefaultArgs: async () => ({})
}))
vi.mock('./claude-structured-launch-home', () => ({
  claudeLastLaunchedHome: () => undefined,
  claudeLaunchResumesTranscript: vi.fn(async () => false)
}))
vi.mock('../../../mcp-servers/session-host-mcp-delivery', () => ({
  deliverHostMcpServers: async () => ({ hostNames: [], servers: [] }),
  noteSessionIgnoresHostMcp: () => {}
}))
vi.mock('../../../mcp-servers/session-mcp-tools', () => ({
  withSessionMcpToolsEnv: (env: Record<string, string>) => env
}))

const basis = {
  record: {
    sessionId: 'session-1',
    location: { workspaceId: 'workspace-1', wslDistro: null },
    accountHome: { agent: 'claude', path: '/fixture/personal' }
  },
  launchDirectory: async () => '/fixture/workspace',
  launchEnv: async () => ({}),
  baseEnvironment: async () => ({}),
  refreshAfterMissingProgram: async () => false,
  visuals: async () => null,
  linkedSkills: async () => ({ root: null, projects: [] }),
  toolServers: async () => ({ tools: [], hostNames: [], beside: () => ({ tools: [] }) }),
  permissionMode: 'ask',
  toolFree: false,
  readOnly: false
}

type LaunchPart = ReturnType<typeof claudeStructuredLaunchPart>

async function launch() {
  const resolve = claudeStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    resolveAuthPolicy: () => ({ account: 'managed' })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies every basis field the Claude launch part reads.
  const stubBasis = basis as unknown as Parameters<LaunchPart>[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a new chat's identity; the launch part reads only these two fields.
  const identity = {
    sessionId: 'session-1',
    providerHandle: null
  } as unknown as Parameters<LaunchPart>[1]
  const result = await resolve(stubBasis, identity)
  return result.launch
}

beforeEach(() => {
  vi.mocked(prepareClaudeLaunchAccount).mockClear()
  vi.mocked(claudeLaunchResumesTranscript).mockReset().mockResolvedValue(false)
})

it('spawns fresh on the pinned account beside a kept agent, and keeps its account to publish', async () => {
  vi.mocked(keptClaudeAgentAccountRecipe).mockReturnValue(KEPT)
  const launched = await launch()
  // The reattach can still find the kept agent gone, and then this launch spawns a new one.
  expect(launched.accountRecipe).toEqual(PINNED)
  expect(launched.claudeConfigDir).toBe(PINNED.home)
  expect(launched.keptAccountRecipe).toEqual(KEPT)
  // Only a reattached kept agent publishes the account it runs on.
  publishKeptClaudeAccount(launched)
  expect(launched.accountRecipe).toEqual(KEPT)
  expect(launched.claudeConfigDir).toBe(KEPT.home)
})

it('prepares the pinned account when no agent was kept', async () => {
  vi.mocked(keptClaudeAgentAccountRecipe).mockReturnValue(null)
  const launched = await launch()
  expect(launched.accountRecipe).toEqual(PINNED)
  expect(launched.claudeConfigDir).toBe(PINNED.home)
  expect(launched.keptAccountRecipe).toBeUndefined()
  publishKeptClaudeAccount(launched)
  expect(launched.accountRecipe).toEqual(PINNED)
})

/** The chat continues a transcript only the kept agent's home can read (an unlinked `projects`). */
function historyOnlyInKeptHome(): AgentSessionPreSpawnError {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch part reads only these two fields of the provider context.
  vi.mocked(activeProviderContext).mockReturnValue({
    head: null,
    pendingClear: true,
    handleChain: []
  } as never)
  const refusal = new AgentSessionPreSpawnError(new Error('elsewhere'), {
    reason: 'historyInOtherAccount'
  })
  vi.mocked(claudeLaunchResumesTranscript).mockImplementation(async ({ claudeConfigDir }) => {
    if (claudeConfigDir === PINNED.home) {
      throw refusal
    }
    return claudeConfigDir === KEPT.home
  })
  return refusal
}

it('reattaches a kept agent whose history the pinned account cannot read, refusing only a fresh spawn', async () => {
  vi.mocked(keptClaudeAgentAccountRecipe).mockReturnValue(KEPT)
  const refusal = historyOnlyInKeptHome()
  const launched = await launch()
  expect(launched.resumesTranscript).toBe(true)
  expect(launched.freshSpawnRefusal).toBe(refusal)
  expect(launched.accountRecipe).toEqual(PINNED)
})

it('still refuses a launch with no kept agent whose history the pinned account cannot read', async () => {
  vi.mocked(keptClaudeAgentAccountRecipe).mockReturnValue(null)
  const refusal = historyOnlyInKeptHome()
  await expect(launch()).rejects.toBe(refusal)
})

it('reattaches a kept agent when its bot pin can no longer be prepared, refusing only a fresh spawn', async () => {
  vi.mocked(keptClaudeAgentAccountRecipe).mockReturnValue(KEPT)
  const refusal = new AgentSessionPreSpawnError(new Error('signed out'), {
    reason: 'claudeBotAccountUnavailable'
  })
  vi.mocked(prepareClaudeLaunchAccount).mockRejectedValueOnce(refusal)
  const launched = await launch()
  // The launch carries the kept agent's account; the opener refuses a fresh spawn with the pin's reason.
  expect(launched.accountRecipe).toEqual(KEPT)
  expect(launched.claudeConfigDir).toBe(KEPT.home)
  expect(launched.freshSpawnRefusal).toBe(refusal)
})

it('still refuses a launch with no kept agent when its bot pin cannot be prepared', async () => {
  vi.mocked(keptClaudeAgentAccountRecipe).mockReturnValue(null)
  const refusal = new AgentSessionPreSpawnError(new Error('signed out'), {
    reason: 'claudeBotAccountUnavailable'
  })
  vi.mocked(prepareClaudeLaunchAccount).mockRejectedValueOnce(refusal)
  await expect(launch()).rejects.toBe(refusal)
})

it('keeps the pin refusal when the kept home cannot read history found in another account', async () => {
  vi.mocked(keptClaudeAgentAccountRecipe).mockReturnValue(KEPT)
  const refusal = new AgentSessionPreSpawnError(new Error('signed out'), {
    reason: 'claudeBotAccountUnavailable'
  })
  vi.mocked(prepareClaudeLaunchAccount).mockRejectedValueOnce(refusal)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch part reads only these two fields of the provider context.
  vi.mocked(activeProviderContext).mockReturnValue({
    head: null,
    pendingClear: true,
    handleChain: []
  } as never)
  vi.mocked(claudeLaunchResumesTranscript).mockRejectedValue(
    new AgentSessionPreSpawnError(new Error('elsewhere'), { reason: 'historyInOtherAccount' })
  )
  const launched = await launch()
  expect(launched.accountRecipe).toEqual(KEPT)
  expect(launched.freshSpawnRefusal).toBe(refusal)
})
