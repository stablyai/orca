import { pendingInputs } from './terminal-pending-input.test-fixture'
import * as frames from './terminal-move-screen.test-fixture'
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
const paint = (rows: string[]) => `\x1b[2J\x1b[H\x1b[?25l${rows.join('\r\n')}`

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

it.each([
  60,
  100,
  160,
  260,
  'claudePermission65',
  'claudeQuestion65',
  'codexQuestion65',
  'codexMultiDraft',
  'codexPermission65'
] as const)('guards Enter after paste at %s', async (input) => {
  const retry = typeof input === 'number'
  const cols = retry ? input : 65
  const agent = retry || input.startsWith('codex') ? 'codex' : 'claude'
  const { runtime, handle, writes } = terminal(
    agent,
    cols,
    retry ? codexComposer(ACCOUNT_MOVE_CONTINUATION, cols) : paint(frames[input])
  )
  runtime.onPtyData(
    'pty',
    agent === 'codex' ? codexComposer('', cols) : paint(frames.claudeIdle65),
    1
  )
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
      ...(retry ? ['\r', '\r'] : [])
    ])
  } finally {
    await runtime.onPtyExit('pty', 0)
  }
})

it.each(Object.entries(frames))('reads captured %s after reattachment', async (name, lines) => {
  const agent = name.startsWith('claude') ? 'claude' : 'codex'
  const { runtime } = terminal(agent, 65, '')
  Object.assign(runtime, { readCurrentTerminalWaitScreen: async () => ({ lines, sequence: 1 }) })
  runtime['providerSnapshotPreferredPtys'].add('pty')
  try {
    expect((await runtime.prepareMoveInputCheck('pty'))()).toBe(
      name.endsWith('Draft') ? 'draft' : null
    )
  } finally {
    await runtime.onPtyExit('pty', 0)
  }
})

it.each([
  ['driving', '\x1b[O', null],
  ['driving', '\x1b[<35;40;12M', null],
  ['driving', '\x1b[A', 'draft'],
  ['driving', '\x1b[200~paste\x1b[201~', 'draft'],
  ['driving', '\r', 'draft'],
  ['orchestration', 'notice', null],
  ['launch', 'start', null],
  ['launch', '\x1b[200~paste\x1b[201~', 'draft'],
  ['orchestration', '\x1b[200~paste\x1b[201~', 'draft']
] as const)('uses %s input %s on a fresh process with no screen', async (kind, data, reason) => {
  const { runtime } = terminal('claude', 65, '')
  const facts = runtime.terminalRunFacts
  facts.recordSpawnCommit({ id: 'pty', incarnationId: 'inc' })
  facts.recordInput('pty', kind, data, 1_700_000_000_000)
  try {
    const check = await runtime.prepareMoveInputCheck('pty')
    expect(check()).toBe(reason)
    facts.recordInput('pty', 'driving', 'x')
    expect(check()).toBe('typing')
  } finally {
    await runtime.onPtyExit('pty', 0)
  }
})

function confirmedTurn(agent: 'claude' | 'codex', isReattach: boolean) {
  const { runtime } = terminal(agent, 120, '')
  const facts = runtime.terminalRunFacts
  const at = 1_700_000_000_000
  const paneKey = 'tab:11111111-1111-4111-8111-111111111111'
  facts.recordSpawnCommit({ id: 'pty', incarnationId: 'inc', isReattach })
  Object.assign(runtime, {
    readHookRowJoinForPty: () => ({
      handles: [],
      paneKeys: new Set([paneKey]),
      hookRows: [
        {
          paneKey,
          agentType: agent,
          state: 'working',
          receivedAt: at + 1,
          stateStartedAt: at + 1,
          turnStartedAt: at + 1,
          prompt: 'submitted',
          connectionId: null
        }
      ]
    })
  })
  return { runtime, facts, at }
}

it.each(pendingInputs)(
  'checks $name before trusting input history',
  async ({ agent, name, lines, draft, expected }) => {
    const { runtime, facts, at } = confirmedTurn(agent, false)
    if (name !== 'prefill') {
      facts.recordInput(
        'pty',
        'driving',
        name === 'ctrlJ' ? '\n' : name === 'twoNotesCtrlN' ? '\x0e' : '\r',
        at
      )
    }
    Object.assign(runtime, {
      readCurrentTerminalWaitScreen: async () => ({ lines, draft: draft ?? undefined, sequence: 1 })
    })
    try {
      expect((await runtime.prepareMoveInputCheck('pty'))()).toBe(expected)
      facts.delete('pty')
      expect((await runtime.prepareMoveInputCheck('pty'))()).toBe(expected)
    } finally {
      await runtime.onPtyExit('pty', 0)
    }
  }
)

it('trusts a confirmed turn until the next typed input, even without a screen', async () => {
  const { runtime, facts, at } = confirmedTurn('codex', true)
  try {
    expect((await runtime.prepareMoveInputCheck('pty'))()).toBe('screen_unavailable')
    facts.recordInput('pty', 'driving', '\n', at)
    expect((await runtime.prepareMoveInputCheck('pty'))()).toBe('draft')
    facts.recordInput('pty', 'driving', '\r', at)
    expect((await runtime.prepareMoveInputCheck('pty'))()).toBeNull()
    facts.recordInput('pty', 'driving', '\x1b[A', at + 2)
    expect((await runtime.prepareMoveInputCheck('pty'))()).toBe('draft')
  } finally {
    await runtime.onPtyExit('pty', 0)
  }
})

it('keeps the visible answer when the footer was cropped on restore', async () => {
  const { runtime } = terminal('claude', 65, '')
  runtime.onPtyData('pty', paint(frames.claudeQuestionDraft.slice(0, -1)), 1)
  try {
    expect((await runtime.prepareMoveInputCheck('pty'))()).toBe('draft')
  } finally {
    await runtime.onPtyExit('pty', 0)
  }
})
