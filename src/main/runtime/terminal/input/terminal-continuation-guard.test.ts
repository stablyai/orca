import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { ACCOUNT_MOVE_CONTINUATION } from '../../../../shared/agent-session/lifecycle/stopping/account-move-continuation'

function codexComposer(text: string, cols: number) {
  const rows = ['']
  for (const word of text.split(' ')) {
    const next = `${rows.at(-1)} ${word}`.trim()
    if (next.length > cols - 4) {
      rows.push(word)
    } else {
      rows[rows.length - 1] = next
    }
  }
  const body = rows.map((row, i) => (i ? '  ' : '\x1b[1m›\x1b[22m ') + row).join('\r\n')
  return `\x1b[2J\x1b[H${body}\x1b7\r\n\r\n  \x1b[2mgpt-5.4 high · ~/project\x1b[22m\x1b8`
}
const empty = `\x1b[2J\x1b[H${'─'.repeat(80)}\r\n❯ \x1b7\r\n${'─'.repeat(80)}\x1b8`
const permission =
  '\x1b[2J\x1b[H Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel'
const question = (answer: string) =>
  `\x1b[2J\x1b[H Which branch?\r\n   1. main\r\n   2. release\r\n ❯ 3. ${
    answer
  }\x1b7\r\n Enter to select · Esc to cancel\x1b8`

function terminal(agent: 'codex' | 'claude', cols: number, afterPaste: string) {
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  const writes: string[] = []
  runtime.setPtyController({
    getSize: () => ({ cols, rows: 30 }),
    getForegroundProcess: async () => agent,
    kill: () => true,
    write: (id, data) => {
      writes.push(data)
      if (data.startsWith('\x1b[200~')) {
        runtime.onPtyData(id, afterPaste, 2)
      }
      return true
    }
  })
  runtime['registerPty']('pty', 'workspace', null, {
    tabId: 'tab',
    leafId: '11111111-1111-4111-8111-111111111111',
    incarnationId: 'inc',
    launchedAgent: agent,
    freshSpawn: true
  })
  const pty = runtime['ptysById'].get('pty')!
  pty.launchAgent = agent
  const handle = runtime['issuePtyHandle'](pty)
  return { runtime, writes, handle }
}

it.each([60, 100, 160, 260, permission, question('Type something')])(
  'guards Enter after paste at %s',
  async (input) => {
    const codex = typeof input === 'number'
    const cols = codex ? input : 100
    const { runtime, handle, writes } = terminal(
      codex ? 'codex' : 'claude',
      cols,
      codex ? codexComposer(ACCOUNT_MOVE_CONTINUATION, cols) : input
    )
    runtime.onPtyData('pty', codex ? codexComposer('', cols) : empty, 1)
    try {
      await runtime.sendTerminalAgentPrompt(handle, ACCOUNT_MOVE_CONTINUATION, {
        inputKind: 'launch',
        composerReady: true,
        acceptQueued: true,
        requestId: 'move',
        observationTimeoutMs: 0,
        manualContinuation: () => {},
        withholdSubmitOnDialog: true
      })
      expect(writes).toEqual([
        `\x1b[200~${ACCOUNT_MOVE_CONTINUATION}\x1b[201~`,
        ...(codex ? ['\r', '\r'] : [])
      ])
    } finally {
      await runtime.onPtyExit('pty', 0)
    }
  }
)

it.each([
  [empty, null],
  [permission, null],
  [question('Type something'), null],
  [question('use the hotfix branch'), 'draft'],
  [`${empty}\x1b[2J\x1b[H Showing detailed transcript · ctrl+o to toggle`, 'screen_unavailable']
] as const)('checks for unsent input before closing %s', async (screen, reason) => {
  const { runtime } = terminal('claude', 100, '')
  runtime.onPtyData('pty', screen, 1)
  try {
    expect((await runtime.prepareMoveInputCheck('pty'))()).toBe(reason)
  } finally {
    await runtime.onPtyExit('pty', 0)
  }
})
