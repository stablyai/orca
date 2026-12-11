import { afterEach, expect, it } from 'vitest'
import { installClaudeAccountPins } from '../../../claude-accounts/profiles/routing/claude-account-pins'
import { eligibleAccountSwitchCut } from './structured-agent-session-switch-eligibility'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'

const HOST = 'host-local'
const FLOOR = 1_000
const CUT: HostUsageLimitCut = { turnItemId: 'turn-1', turnEndedAt: FLOOR + 1, fence: 2, chain: 0 }
const HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/selected' }

const record = (
  provider: string,
  workspaceId: string,
  sessionId = `${provider}-${workspaceId}`
) => ({
  sessionId,
  provider,
  location: { executionHostId: HOST, workspaceId, wslDistro: null },
  launchedAccount: { fence: 2, accountHome: HOME },
  lease: { runtimeFence: 2 }
})

const RECORDS = new Map([
  ['pinned', record('claude', 'bot-home')],
  ['unpinned', record('claude', 'project')],
  ['codex-in-bot-home', record('codex', 'bot-home')],
  ['launched', record('claude', 'project', 'launched')]
])

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: eligibility reads only these fields
const deps = {
  store: {
    hostId: HOST,
    getRecord: (id: string) => RECORDS.get(id),
    isSessionTabVisible: () => true,
    isSessionInBackground: () => false
  },
  usageLimitAutoContinue: {
    automaticSwitchAdapters: new Map([
      ['claude', { after: () => FLOOR }],
      ['codex', { after: () => FLOOR }]
    ]),
    isWorkspaceAsleep: () => false
  }
} as unknown as Parameters<typeof eligibleAccountSwitchCut>[0]

const eligible = (id: string) => eligibleAccountSwitchCut(deps, id, CUT, true, () => false)

afterEach(() => installClaudeAccountPins(undefined))

it('keeps a chat pinned to a bot account out of automatic switching', () => {
  installClaudeAccountPins({
    bot: (workspaceId) => (workspaceId === 'bot-home' ? 'bot-account' : null)
  })
  expect(eligible('pinned')).toBeNull()
})

it('still switches an unpinned chat, and the same chat once its pin is cleared', () => {
  installClaudeAccountPins({
    bot: (workspaceId) => (workspaceId === 'bot-home' ? 'bot-account' : null)
  })
  expect(eligible('unpinned')).toMatchObject({ id: 'unpinned', home: HOME })
  installClaudeAccountPins(undefined)
  expect(eligible('pinned')).toMatchObject({ id: 'pinned', home: HOME })
})

it('considers only the unpinned chats when pinned and unpinned ones hit their limit together', () => {
  installClaudeAccountPins({
    bot: (workspaceId) => (workspaceId === 'bot-home' ? 'bot-account' : null)
  })
  const considered = [...RECORDS.keys()].filter((id) => eligible(id) !== null)
  // A pin names a Claude account, so a Codex chat in the bot's home still switches as before.
  expect(considered).toEqual(['unpinned', 'codex-in-bot-home', 'launched'])
})

it('keeps a chat started on its own account with --account out of automatic switching', () => {
  installClaudeAccountPins({
    bot: () => null,
    launch: (sessionId) => (sessionId === 'launched' ? 'chosen-account' : null)
  })
  expect(eligible('launched')).toBeNull()
  expect(eligible('unpinned')).toMatchObject({ id: 'unpinned', home: HOME })
})
