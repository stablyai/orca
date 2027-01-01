import * as routes from '../../agent-session/launch/structured-agent-account-route'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClaudeAccountSelectionChange } from '#shared/agent-accounts/managed-account-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { OrcaRuntimeService } from '../../orca-runtime'

const capture = (name: string): string =>
  readFileSync(join(__dirname, '../../__fixtures__', `${name}.txt`), 'utf8')

const CLAUDE_EMPTY = capture('claude-2-1-316-default-unlabelled-empty')
const CLAUDE_DRAFT = capture('claude-2-1-316-default-unlabelled-middle')
// Claude paints its suggestion dim, right of the caret.
const CLAUDE_SUGGESTION = `${CLAUDE_EMPTY}\x1b7\x1b[2mrun the tests again\x1b[22m\x1b8`
// Claude 2.1.358 full-screen and unfocused, so without a native cursor or a painted caret.
const RULE = '─'.repeat(100)
const CLAUDE_SHELL = `\x1b[?1049h\x1b[?25l${RULE}\r\n!\u00a0rm -rf bui\x1b7\r\n${RULE}\r\n\r\n  ! for shell mode\x1b8`
// Taller than its box, with the cursor back at the start. It begins like Claude's placeholder.
const CLAUDE_TALL_DRAFT = `\x1b[?1049h\x1b[?1004h\x1b[?25l${RULE}\r\n❯ \x1b7Try "make deploy" first\r\n  second line\r\n─── ↓ 5 more ${'─'.repeat(87)}\x1b8`
// Codex drops its footer under a draft taller than its composer and marks the hidden top with a dim arrow.
const CODEX_TALL_DRAFT =
  '\x1b[?25h\x1b[H\x1b[2J\x1b[10;1H\x1b[1m›\x1b[22m fourth line\x1b[10;97H\x1b[2m↑\x1b[22m' +
  '\x1b[11;1H  fifth line'

// Codex 0.177.3 after a usage limit, with background fill or a pair of rules.
const CODEX_WRAPPED_STATUS =
  '\r\n\r\n  gpt-5.4 default · ~/long-path-for-local-qa-\r\n  example/one-two-three-four-five-six-seven-' +
  '\r\n  eight-nine · LIMITTEST example\r\n  ⚠ 1 warning · f2 to view'
const CODEX_RULE = `\x1b[38;5;244m${'─'.repeat(100)}\x1b[39m`
const CODEX_PROMPT = '\x1b[1m›\x1b[0m '

const at = (accountId: string) => ({
  state: { accounts: [], activeAccountId: accountId },
  accountId
})
const A_TO_B: ClaudeAccountSelectionChange = {
  target: { runtime: 'host' },
  before: at('a'),
  after: at('b')
}

class ComposerRuntime extends OrcaRuntimeService {
  constructor() {
    super()
    const moves = this.parts.usageLimits['paneMoves'].claude
    vi.spyOn(moves, 'paneOf').mockImplementation((pty) => {
      const running = moves.restartedPanes.get(pty.ptyId)
      return running ? { pty, paneKey: pty.ptyId, session: running.session } : null
    })
  }

  async show(ptyId: string, agent: TuiAgent, screen: string): Promise<void> {
    this.parts.registry.registerPty(ptyId, 'wt-1')
    this.parts.records.ptysById.get(ptyId)!.launchAgent = agent
    this.parts.ingestion.onPtyData(ptyId, screen, 1)
    await this.parts.screens.headlessTerminals.get(ptyId)!.writeChain
  }

  selectClaudeElsewhere(change: ClaudeAccountSelectionChange) {
    return this.parts.usageLimits.onClaudeAccountSelected(change)
  }

  showSelectedClaudeAccount(accountId: string): void {
    vi.spyOn(this.parts.host.accounts, 'getClaudeAccountsSnapshot').mockReturnValue(
      at(accountId).state
    )
  }

  runClaudeConversation(ptyId: string, accountId: string): void {
    this.parts.usageLimits['paneMoves'].claude.restartedPanes.set(ptyId, {
      session: { key: 'session_id', id: ptyId },
      accountId
    })
  }
}

let runtime: ComposerRuntime
const shown: string[] = []

async function runtimeShowing(panes: [ptyId: string, agent: TuiAgent, screen: string][]) {
  runtime = new ComposerRuntime()
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    serializeProviderBuffer: async (ptyId) =>
      ptyId.startsWith('unshown')
        ? {
            data: ptyId === 'unshown-tall-draft' ? CLAUDE_TALL_DRAFT : CLAUDE_EMPTY,
            cols: 100,
            rows: 30,
            seq: 1,
            source: 'headless'
          }
        : null,
    // The sizes the recordings were made at.
    getSize: (ptyId) =>
      ptyId.startsWith('agy')
        ? { cols: 120, rows: 40 }
        : ptyId === 'codex-placeholder'
          ? { cols: 80, rows: 24 }
          : { cols: 100, rows: 30 }
  })
  for (const [ptyId, agent, screen] of panes) {
    await runtime.show(ptyId, agent, screen)
    shown.push(ptyId)
  }
  return runtime
}

afterEach(() => {
  for (const ptyId of shown.splice(0)) {
    runtime.parts.exits.onPtyExit(ptyId, 0)
  }
})

it('counts only text a person typed as unsent, whatever else the composer shows', async () => {
  const panes = await runtimeShowing([
    ['claude-draft', 'claude', CLAUDE_DRAFT],
    ['claude-empty', 'claude', CLAUDE_EMPTY],
    ['claude-suggestion', 'claude', CLAUDE_SUGGESTION],
    ['codex-wrapped', 'codex', `${CODEX_PROMPT}my unsent note\x1b7${CODEX_WRAPPED_STATUS}\x1b8`],
    [
      'codex-sent',
      'codex',
      `${CODEX_PROMPT}\x1b7\x1b[2mAsk Codex to do anything\x1b[0m${CODEX_WRAPPED_STATUS}\x1b8`
    ],
    [
      'codex-ruled',
      'codex',
      `${CODEX_RULE}\r\n${CODEX_PROMPT}retain it\x1b7\r\n${CODEX_RULE}\r\n  100% context left\x1b8`
    ],
    [
      'codex-ruled-newline',
      'codex',
      `${CODEX_RULE}\r\n${CODEX_PROMPT}retain it\x1b7\r\n\r\n${CODEX_RULE}\r\n  100% context left\x1b8`
    ],
    [
      'codex-ruled-tall',
      'codex',
      `${CODEX_RULE}\r\n${CODEX_PROMPT}first line\x1b7\r\n  second ↓\x1b[100G\x1b[2m↓\x1b[0m\r\n${CODEX_RULE}\x1b8`
    ],
    // Filled to the pane's end, with no footer: the model-like line is the person's.
    [
      'codex-filled-full',
      'codex',
      '\x1b[48;5;236m\x1b[K\x1b[1m›\x1b[22m retain it\x1b7\r\n\x1b[K\r\n\x1b[K  gpt-5.4 high · note\r\n\x1b[K\x1b8'
    ],
    [
      'codex-shell',
      'codex',
      '\x1b[1m!\x1b[0m ls -la\x1b7\r\n\r\n  gpt-5.4 default · ~\r\n  Shell mode\x1b8'
    ],
    [
      'codex-shell-empty',
      'codex',
      '\x1b[1m!\x1b[0m \x1b7\r\n\r\n  gpt-5.4 default · ~\r\n  Shell mode\x1b8'
    ],
    ['claude-shell', 'claude', CLAUDE_SHELL],
    ['claude-tall-draft', 'claude', CLAUDE_TALL_DRAFT],
    ['codex-tall-draft', 'codex', CODEX_TALL_DRAFT],
    ['codex-placeholder', 'codex', capture('codex-0-137-0-rotating-placeholder')],
    ['agy-draft', 'antigravity', capture('antigravity-1-4-11-draft-with-background-task')],
    ['agy-ready', 'antigravity', capture('antigravity-1-4-11-ready-background-task')],
    ['no-composer', 'claude', 'plain output\r\n']
  ])
  expect(shown.filter((ptyId) => panes.parts.input.composerHoldsUnsentText(ptyId))).toEqual([
    'claude-draft',
    'codex-wrapped',
    'codex-ruled',
    'codex-ruled-newline',
    'codex-ruled-tall',
    'codex-filled-full',
    'codex-shell',
    'codex-shell-empty',
    'claude-shell',
    'claude-tall-draft',
    'codex-tall-draft',
    'agy-draft'
  ])
  const shells = ['codex-shell', 'codex-shell-empty', 'claude-shell']
  expect(shells.map((ptyId) => panes.parts.screens.readCaughtUpComposerTypedText(ptyId))).toEqual([
    '!ls -la',
    '!',
    '!rm -rf bui'
  ])
  // Part of a draft must not pass for the whole.
  const partial = ['codex-ruled-tall', 'codex-filled-full', 'claude-tall-draft']
  expect(partial.map((ptyId) => panes.parts.screens.readCaughtUpComposerTypedText(ptyId))).toEqual([
    null,
    null,
    null
  ])
})

it('keeps text typed while a terminal waits for the host to restart it, unless a person chose to', async () => {
  const panes = await runtimeShowing([
    ['typed', 'claude', CLAUDE_EMPTY],
    ['mid-frame', 'claude', CLAUDE_EMPTY]
  ])
  panes.runClaudeConversation('typed', 'a')
  panes.runClaudeConversation('mid-frame', 'a')
  panes.showSelectedClaudeAccount('b')
  const wouldStop: [ptyId: string, stops: boolean][] = []
  vi.spyOn(panes.parts.restarts, 'restartAgentPaneInPlace').mockImplementation(
    async (ptyId, _session, stillCurrent, beforeStop) => {
      panes.parts.ingestion.onPtyData(ptyId, ptyId === 'typed' ? CLAUDE_DRAFT : '\x1b[?2026h', 2)
      const current = await stillCurrent?.()
      wouldStop.push([ptyId, !!current && !!beforeStop?.(panes.parts.records.ptysById.get(ptyId)!)])
      return { ok: false, reason: 'busy' }
    }
  )

  const guard = vi.spyOn(routes, 'manualAccountMovesEnabled').mockReturnValue(true)
  const host = panes.parts.usageLimits['paneMoves'].claude['host']
  const update = (patch: Partial<ReturnType<typeof getDefaultSettings>>) => {
    settings.mockReturnValue({ ...host.getSettings()!, ...patch })
  }
  Object.assign(host, { updateSettings: update })
  const settings = vi.spyOn(host, 'getSettings').mockReturnValue({
    ...getDefaultSettings('/fixture'),
    claudeAccountSwitchRunningSessions: 'restart',
    activeClaudeManagedAccountIdsByRuntime: {
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'person', keep: true }
    }
  })
  expect(await panes.parts.usageLimits.moveRunningClaudePanes(A_TO_B)).toBeUndefined()
  await panes.parts.usageLimits.moveRunningClaudePanes({ ...A_TO_B, runningSessions: 'restart' })
  expect(host.getSettings()?.activeClaudeManagedAccountIdsByRuntime?.hostPick).toEqual({
    id: 'b',
    by: 'person'
  })
  settings.mockRestore()
  guard.mockRestore()
  // The plan read both prompts as empty, so one unreadable by now still moves as announced.
  const switched = [
    ['typed', false],
    ['mid-frame', true]
  ]
  await vi.waitFor(() => expect(wouldStop).toEqual(switched))
  // Under Ask, the switch leaves the same terminals running until a person answers.
  expect(await panes.parts.usageLimits.moveRunningClaudePanes(A_TO_B)).toMatchObject({
    canRestart: 2
  })
  await panes.parts.usageLimits.moveRunningClaudePanes({ ...A_TO_B, answersAskFor: 'b' })
  await vi.waitFor(() =>
    expect(wouldStop).toEqual([...switched, ['typed', true], ['mid-frame', true]])
  )
})

it("restarts no terminal over a tall draft that only the daemon's snapshot shows", async () => {
  const panes = await runtimeShowing([])
  panes.parts.registry.registerPty('unshown-tall-draft', 'wt-1')
  panes.runClaudeConversation('unshown-tall-draft', 'a')
  panes.showSelectedClaudeAccount('b')
  const restart = vi.spyOn(panes.parts.restarts, 'restartAgentPaneInPlace')

  expect(
    await panes.parts.usageLimits.moveRunningClaudePanes({ ...A_TO_B, runningSessions: 'restart' })
  ).toMatchObject({ notMoved: 1 })
  expect(restart).not.toHaveBeenCalled()
})
