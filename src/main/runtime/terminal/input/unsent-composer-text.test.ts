import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClaudeAccountSelectionChange } from '../../../../shared/agent-accounts/managed-account-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { OrcaRuntimeService } from '../../orca-runtime'

const capture = (name: string): string =>
  readFileSync(join(__dirname, '../../__fixtures__', `${name}.txt`), 'utf8')

const CLAUDE_EMPTY = capture('claude-2-1-316-default-unlabelled-empty')
const CLAUDE_DRAFT = capture('claude-2-1-316-default-unlabelled-middle')
// Claude paints its suggestion dim, right of the caret.
const CLAUDE_SUGGESTION = `${CLAUDE_EMPTY}\x1b7\x1b[2mrun the tests again\x1b[22m\x1b8`
// Codex drops its footer under a draft taller than its composer and marks the hidden top with a dim arrow.
const CODEX_TALL_DRAFT =
  '\x1b[?25h\x1b[H\x1b[2J\x1b[10;1H\x1b[1m›\x1b[22m fourth line\x1b[10;97H\x1b[2m↑\x1b[22m' +
  '\x1b[11;1H  fifth line'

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
    const { restartedPanes } = this.claudePaneMoves
    vi.spyOn(this.claudePaneMoves, 'paneOf').mockImplementation((pty) => {
      const running = restartedPanes.get(pty.ptyId)
      return running ? { pty, paneKey: pty.ptyId, session: running.session } : null
    })
  }

  async show(ptyId: string, agent: TuiAgent, screen: string): Promise<void> {
    this.registerPty(ptyId, 'wt-1')
    this.ptysById.get(ptyId)!.launchAgent = agent
    this.onPtyData(ptyId, screen, 1)
    await this.headlessTerminals.get(ptyId)!.writeChain
  }

  selectClaudeElsewhere(change: ClaudeAccountSelectionChange) {
    return this.onClaudeAccountSelected(change)
  }

  showSelectedClaudeAccount(accountId: string): void {
    vi.spyOn(this.accounts, 'getClaudeAccountsSnapshot').mockReturnValue(at(accountId).state)
  }

  runClaudeConversation(ptyId: string, accountId: string): void {
    this.claudePaneMoves.restartedPanes.set(ptyId, {
      session: { key: 'session_id', id: ptyId },
      accountId
    })
  }
}

let runtime: ComposerRuntime
const shown: string[] = []

async function runtimeShowing(panes: [ptyId: string, agent: TuiAgent, screen: string][]) {
  runtime = new ComposerRuntime()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    serializeProviderBuffer: async (ptyId) =>
      ptyId.startsWith('unshown')
        ? {
            data: ptyId === 'unshown-draft' ? CLAUDE_DRAFT : CLAUDE_EMPTY,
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
    runtime.onPtyExit(ptyId, 0)
  }
})

it('counts only text a person typed as unsent, whatever else the composer shows', async () => {
  const panes = await runtimeShowing([
    ['claude-draft', 'claude', CLAUDE_DRAFT],
    ['claude-empty', 'claude', CLAUDE_EMPTY],
    ['claude-suggestion', 'claude', CLAUDE_SUGGESTION],
    ['codex-tall-draft', 'codex', CODEX_TALL_DRAFT],
    ['codex-placeholder', 'codex', capture('codex-0-137-0-rotating-placeholder')],
    ['agy-draft', 'antigravity', capture('antigravity-1-4-11-draft-with-background-task')],
    ['agy-ready', 'antigravity', capture('antigravity-1-4-11-ready-background-task')],
    ['no-composer', 'claude', 'plain output\r\n']
  ])
  expect(shown.filter((ptyId) => panes.composerHoldsUnsentText(ptyId))).toEqual([
    'claude-draft',
    'codex-tall-draft',
    'agy-draft'
  ])
})

it('names the Claude terminals that may have unsent text when the CLI or a phone switches accounts', async () => {
  const panes = await runtimeShowing([
    ['draft', 'claude', CLAUDE_DRAFT],
    ['empty', 'claude', CLAUDE_EMPTY],
    // Stopped inside a synchronized frame, so what the prompt holds is unknown.
    ['mid-frame', 'claude', `${CLAUDE_EMPTY}\x1b[?2026h`],
    ['codex', 'codex', CODEX_TALL_DRAFT]
  ])
  // Reattached after a relaunch, before anything showed them: only the provider has their screens.
  for (const ptyId of ['unshown-draft', 'unshown-empty']) {
    panes.registerPty(ptyId, 'wt-1')
    panes['ptysById'].get(ptyId)!.launchAgent = 'claude'
    shown.push(ptyId)
  }
  panes.attachWindow(1)
  const accountSelectedElsewhere = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the switch calls only this notice.
  panes.setNotifier({ accountSelectedElsewhere } as never)
  // The desktop undid the first switch while its prompts were being read.
  panes.showSelectedClaudeAccount('a')
  await panes.selectClaudeElsewhere(A_TO_B)
  await panes.selectClaudeElsewhere({ ...A_TO_B, before: at('b'), after: at('a') })

  await vi.waitFor(() => expect(accountSelectedElsewhere).toHaveBeenCalled())
  expect(accountSelectedElsewhere.mock.calls).toEqual([
    [
      'claude',
      {
        ...A_TO_B,
        before: at('b'),
        after: at('a'),
        unsentPtyIds: ['draft', 'mid-frame', 'unshown-draft'],
        promptsReadAt: expect.any(Number)
      }
    ]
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
  vi.spyOn(panes, 'restartAgentPaneInPlace').mockImplementation(
    async (ptyId, _session, stillCurrent, beforeStop) => {
      panes.onPtyData(ptyId, ptyId === 'typed' ? CLAUDE_DRAFT : '\x1b[?2026h', 2)
      const current = await stillCurrent?.()
      wouldStop.push([ptyId, !!current && !!beforeStop?.(panes['ptysById'].get(ptyId)!)])
      return { ok: false, reason: 'busy' }
    }
  )

  await panes.moveRunningClaudePanes({ ...A_TO_B, runningSessions: 'restart' })
  // The plan read both prompts as empty, so one unreadable by now still moves as announced.
  const switched = [
    ['typed', false],
    ['mid-frame', true]
  ]
  await vi.waitFor(() => expect(wouldStop).toEqual(switched))
  // Under Ask, the switch leaves the same terminals running until a person answers.
  expect(await panes.moveRunningClaudePanes(A_TO_B)).toMatchObject({ canRestart: 2 })
  await panes.moveRunningClaudePanes({ ...A_TO_B, answersAskFor: 'b' })
  await vi.waitFor(() =>
    expect(wouldStop).toEqual([...switched, ['typed', true], ['mid-frame', true]])
  )
})
