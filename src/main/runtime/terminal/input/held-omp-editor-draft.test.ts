import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { AGENT_PROMPT_BRACKETED_PASTE_END } from '../../../../shared/agent-launch/startup/agent-prompt-injection'

const TASK = 'first paragraph of the task\n\nsecond paragraph of the task'
/** OMP 19.5's default editor at 100 columns: `╰─ ` leads its first row, three blanks the rest. */
const editor = (text: string): string =>
  `\x1b[H\x1b[2J\x1b[20;1H╰─ ${text.replaceAll('\n', '\r\n   ')}`
/** A program's status report; OMP sends its first one after its submit handler is installed. */
const report = (state: string, app = 'omp'): string => `\x1b]7501;state=${state}:app=${app}\x1b\\`
/** A program leaving the terminal: it drops its report, then the shell titles the terminal again. */
const LEFT = '\x1b]7501;state=clear\x1b\\\x1b]0;C:\\WINDOWS\\system32\\cmd.exe\x07'
const HOLDING_TASK = editor(TASK)
const TOOK_TASK = editor('') + report('working')

type OmpPaneOptions = {
  /** The screen OMP paints once a paste lands, whether or not Enter came with it. */
  afterPaste: string
  /** OMP's reaction to each later Enter, by its 1-based count: the screen it paints, if any. */
  onEnter?: (bareEnters: number) => string | undefined
  /** What the terminal received before the send. A starting OMP has reported nothing. */
  before?: string
}

async function startOmpPane(options: OmpPaneOptions) {
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  let now = 10_000
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, { launchAgent?: string; incarnationId?: string | null }>
    handles: Map<string, unknown>
    headlessTerminals: Map<string, { writeChain: Promise<void> }>
  }
  const feed = (chunk: string): void => {
    runtime.onPtyData('pty-omp', chunk, ++now)
  }
  const bareEnters = (): number => writes.filter((chunk) => chunk === '\r').length
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      const screen = data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)
        ? options.afterPaste
        : data === '\r'
          ? options.onEnter?.(bareEnters())
          : undefined
      if (screen !== undefined) {
        feed(screen)
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'omp',
    getSize: () => ({ cols: 100, rows: 30 })
  })
  internals.registerPty('pty-omp', 'wt-omp')
  const pty = internals.ptysById.get('pty-omp')!
  pty.launchAgent = 'omp'
  pty.incarnationId = 'inc-1'
  internals.issuePtyHandle(pty)
  const [handle] = internals.handles.keys()
  feed(editor(''))
  await internals.headlessTerminals.get('pty-omp')!.writeChain
  if (options.before) {
    feed(options.before)
    await internals.headlessTerminals.get('pty-omp')!.writeChain
  }
  return {
    writes,
    bareEnters,
    send: () =>
      runtime.sendTerminalAgentPrompt(handle, TASK, {
        inputKind: 'launch',
        composerReady: true,
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-omp-retry'
      }),
    exit: () => runtime.onPtyExit('pty-omp', 0)
  }
}

describe('OMP gated submit retry', () => {
  it('presses Enter again when OMP kept the task in its editor, and stops once it is taken', async () => {
    // OMP takes the pasted text while starting up but not the Enter written with it.
    const pane = await startOmpPane({
      afterPaste: HOLDING_TASK,
      onEnter: (bareEnters) => (bareEnters === 1 ? TOOK_TASK : undefined)
    })
    try {
      expect((await pane.send()).accepted).toBe(true)
      // The first Enter still shares the paste's write, which is how OMP reads a submitted paste.
      expect(pane.writes[0]).toContain(`${AGENT_PROMPT_BRACKETED_PASTE_END}\r`)
      expect(pane.bareEnters()).toBe(1)
    } finally {
      await pane.exit()
    }
  })

  // OMP leaves Enter unanswered only while it starts, so the retry is for an OMP that has reported nothing.
  it.each([
    ['idle before its first turn', report('idle')],
    ['in a turn', report('working')],
    ['past a turn', report('working') + report('done')]
  ])('leaves an OMP that is %s alone, even with the task in its editor', async (_name, before) => {
    const pane = await startOmpPane({
      afterPaste: HOLDING_TASK,
      onEnter: () => TOOK_TASK,
      before
    })
    try {
      expect((await pane.send()).accepted).toBe(true)
      expect(pane.bareEnters()).toBe(0)
    } finally {
      await pane.exit()
    }
  })

  // The terminal keeps its turn count when a program leaves, so the count says nothing about the OMP starting now.
  it.each(['omp', 'claude'])(
    'presses Enter again for an OMP starting in a terminal where %s ran a turn and left',
    async (app) => {
      const pane = await startOmpPane({
        afterPaste: HOLDING_TASK,
        onEnter: (bareEnters) => (bareEnters === 1 ? TOOK_TASK : undefined),
        before: report('working', app) + report('done', app) + LEFT
      })
      try {
        expect((await pane.send()).accepted).toBe(true)
        expect(pane.bareEnters()).toBe(1)
      } finally {
        await pane.exit()
      }
    }
  )
})
