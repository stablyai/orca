import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { AGENT_PROMPT_BRACKETED_PASTE_END } from '#shared/agent-launch/startup/agent-prompt-injection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

const FIXTURES_DIR = join(process.cwd(), 'src/main/runtime/__fixtures__')
const READY_COMPOSER_RAW = readFileSync(
  join(FIXTURES_DIR, 'antigravity-ready-account-info-hidden.txt'),
  'utf8'
)
  .split(/\r?\n/)
  .slice(0, 11)
  .join('\r\n')
const READY_COMPOSER_TAIL = '\x1b[>4m\x1b[=0;1u'
const READY_COMPOSER = READY_COMPOSER_RAW.endsWith(READY_COMPOSER_TAIL)
  ? READY_COMPOSER_RAW.slice(0, -READY_COMPOSER_TAIL.length)
  : READY_COMPOSER_RAW

const APPROVAL_PROMPT = '\r\nPermission required\r\nAllow once  Reject\r\n'
const HEADER_REDRAW = '\x1b[6A\t\t   Gemini 3.8 Flash (High)\x1b[K\r\n'
const PASTE_ECHO =
  '\x1b[?25l[Pasted text #1 +5 lines]\r\n\x1b[90m────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\x1b[m\r\n\x1b[90m? for shortcuts\x1b[m\x1b[2A\x1b[28C\x1b[?25h'
const TURN_START_ECHO = '\x1b[2J\x1b[H\x1b]0;Antigravity working\x07\x1b[?25lGenerating...\r\n'
const CODEX_DIALOG =
  '\x1b[2J\x1b[HCodex found new hooks in this project.\r\n› 1. Trust and run them\r\n  2. Skip\r\nPress enter to continue\r\n\x1b[?25h'

function createDeferred() {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

async function createSeededRuntime(opts?: {
  echoPaste?: boolean
  launchAgent?: TuiAgent
  initialChunks?: string[]
}) {
  let now = 10_000
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  runtime.parts.ptyHost.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      if (opts?.echoPaste !== false && data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
        runtime.parts.ingestion.onPtyData('pty-agy', PASTE_ECHO, ++now)
      } else if (data === '\r') {
        runtime.parts.ingestion.onPtyData('pty-agy', TURN_START_ECHO, ++now)
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => opts?.launchAgent ?? 'agy',
    getSize: () => ({ cols: 120, rows: 40 })
  })
  const { records, screens } = runtime.parts
  runtime.parts.registry.registerPty('pty-agy', 'wt-agy')
  const pty = records.ptysById.get('pty-agy')!
  pty.launchAgent = opts?.launchAgent ?? 'antigravity'
  records.terminalIdentity.setPtyIncarnationId(pty, 'inc-1')
  records.issuePtyHandle(pty)
  const [handle] = records.handles.keys()
  const chunks = opts?.initialChunks ?? [APPROVAL_PROMPT, `\x1b[2J\x1b[H${READY_COMPOSER}`]
  for (const chunk of chunks) {
    runtime.parts.ingestion.onPtyData('pty-agy', chunk, ++now)
  }
  await screens.headlessTerminals.get('pty-agy')!.writeChain
  return {
    runtime,
    pty,
    handle,
    writes,
    feed: (chunk: string) => runtime.parts.ingestion.onPtyData('pty-agy', chunk, ++now)
  }
}

/** Holds the headless writeChain behind a gate so a subsequent onPtyData leaves the grid lagging until released. */
function holdHeadlessWriteChain(runtime: OrcaRuntimeService, ptyId: string): () => void {
  const state = runtime.parts.screens.headlessTerminals.get(ptyId)!
  const gate = createDeferred()
  state.writeChain = state.writeChain.then(() => gate.promise)
  return gate.resolve
}

/** Runs a transition on the next wait-screen read (inside permission catch-up). */
function interceptNextWaitScreenRead(
  runtime: OrcaRuntimeService,
  onEnter: () => void | Promise<void>
): void {
  const { terminalScreens } = runtime.parts.screens
  const original = terminalScreens.readForWait.bind(terminalScreens)
  let fired = false
  terminalScreens.readForWait = async (ptyId) => {
    const resultPromise = original(ptyId)
    if (!fired) {
      fired = true
      await onEnter()
    }
    return await resultPromise
  }
}

/** Fires right after the 5th assertWritable (the final pre-paste check after prepareWindowsAntigravityPromptWrite). */
function afterFinalPrePasteAssertWritable(runtime: OrcaRuntimeService, onCall: () => void): void {
  const { writability } = runtime.parts.input['prompts']
  const original = writability.assertExpectedBinding.bind(writability)
  let calls = 0
  writability.assertExpectedBinding = (handle, expected) => {
    original(handle, expected)
    calls += 1
    if (calls === 5) {
      onCall()
    }
  }
}

describe('permission catch-up re-checks writability and submit holds before PTY writes (STA-22005)', () => {
  it.each([
    {
      label: 'PTY stop requested',
      mutate: (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) =>
        ctx.runtime.parts.ptyHost.markPtyStopRequested('pty-agy'),
      expectedError: 'terminal_not_writable'
    },
    {
      label: 'PTY incarnation changed',
      mutate: (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) => {
        ctx.runtime.parts.records.terminalIdentity.setPtyIncarnationId(ctx.pty, 'inc-2')
      },
      expectedError: 'terminal_handle_stale'
    }
  ])(
    'refuses paste with 0 bytes written when $label during final pre-paste permission catch-up',
    async ({ mutate, expectedError }) => {
      const ctx = await createSeededRuntime()
      try {
        let hitFinalCatchUp = false
        afterFinalPrePasteAssertWritable(ctx.runtime, () => {
          const release = holdHeadlessWriteChain(ctx.runtime, 'pty-agy')
          ctx.feed(PASTE_ECHO)
          interceptNextWaitScreenRead(ctx.runtime, () => {
            hitFinalCatchUp = true
            mutate(ctx)
            release()
          })
        })
        await expect(
          ctx.runtime.parts.input.sendTerminalAgentPrompt(ctx.handle, 'hello world', {
            inputKind: 'driving'
          })
        ).rejects.toThrow(expectedError)
        expect(hitFinalCatchUp).toBe(true)
        expect(ctx.writes).toEqual([])
      } finally {
        await ctx.runtime.parts.exits.onPtyExit('pty-agy', 0)
      }
    }
  )

  it.each([
    {
      label: 'PTY stop requested',
      mutate: (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) =>
        ctx.runtime.parts.ptyHost.markPtyStopRequested('pty-agy'),
      expectedError: 'terminal_not_writable'
    },
    {
      label: 'PTY incarnation changed',
      mutate: (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) => {
        ctx.runtime.parts.records.terminalIdentity.setPtyIncarnationId(ctx.pty, 'inc-2')
      },
      expectedError: 'terminal_handle_stale'
    }
  ])(
    'refuses Enter when $label during pre-submit permission catch-up',
    async ({ mutate, expectedError }) => {
      const ctx = await createSeededRuntime()
      try {
        let beforeWriteCalls = 0
        let caughtUp = false
        await expect(
          ctx.runtime.parts.input.sendTerminalAgentPrompt(ctx.handle, 'hello world', {
            inputKind: 'driving',
            beforeWrite: () => {
              beforeWriteCalls += 1
              if (beforeWriteCalls === 2) {
                const release = holdHeadlessWriteChain(ctx.runtime, 'pty-agy')
                ctx.feed(HEADER_REDRAW)
                interceptNextWaitScreenRead(ctx.runtime, () => {
                  caughtUp = true
                  mutate(ctx)
                  release()
                })
              }
            }
          })
        ).rejects.toThrow(expectedError)
        expect(caughtUp).toBe(true)
        expect(ctx.writes).toHaveLength(1)
        expect(ctx.writes.includes('\r')).toBe(false)
      } finally {
        await ctx.runtime.parts.exits.onPtyExit('pty-agy', 0)
      }
    }
  )

  it.each([
    {
      label: 'competing user input arrives',
      duringCatchUp: async (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) => {
        ctx.runtime.parts.records.terminalRunFacts.recordInput('pty-agy', 'driving', 'x')
      },
      expectedHold: 'terminal-input'
    },
    {
      label: 'a dialog paints on the live grid',
      duringCatchUp: async (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) => {
        ctx.feed(CODEX_DIALOG)
      },
      expectedHold: 'agent-interactive-prompt'
    }
  ])(
    'withholds Enter ($expectedHold) when $label during pre-submit permission catch-up',
    async ({ duringCatchUp, expectedHold }) => {
      const ctx = await createSeededRuntime({ echoPaste: false })
      try {
        let beforeWriteCalls = 0
        let caughtUp = false
        const sent = await ctx.runtime.parts.input.sendTerminalAgentPrompt(
          ctx.handle,
          'Carry out the task.',
          {
            inputKind: 'orchestration',
            acceptQueued: true,
            observationTimeoutMs: 0,
            requestId: `req-${expectedHold}`,
            withholdSubmitOnDialog: true,
            beforeWrite: () => {
              beforeWriteCalls += 1
              if (beforeWriteCalls === 2) {
                const release = holdHeadlessWriteChain(ctx.runtime, 'pty-agy')
                ctx.feed(PASTE_ECHO)
                interceptNextWaitScreenRead(ctx.runtime, async () => {
                  caughtUp = true
                  release()
                  await duringCatchUp(ctx)
                  await ctx.runtime.parts.screens.headlessTerminals.get('pty-agy')!.writeChain
                })
              }
            }
          }
        )
        expect(caughtUp).toBe(true)
        expect(ctx.writes).toHaveLength(1)
        expect(ctx.writes.includes('\r')).toBe(false)
        expect(sent.prompt?.submit).toMatchObject({ withheldFor: expectedHold })
      } finally {
        await ctx.runtime.parts.exits.onPtyExit('pty-agy', 0)
      }
    }
  )

  it.each([
    { label: 'launch pre-paste', inputKind: 'launch', workerBrief: undefined, beforePaste: true },
    {
      label: 'worker brief pre-Enter',
      inputKind: 'orchestration',
      workerBrief: true,
      beforePaste: false
    }
  ] as const)(
    'refuses $label when the recipient is replaced during permission catch-up',
    async ({ inputKind, workerBrief, beforePaste }) => {
      const ctx = await createSeededRuntime()
      try {
        let recipient = 'step-1'
        let armed = false
        let caughtUp = false
        await expect(
          ctx.runtime.parts.input.sendTerminalAgentPrompt(ctx.handle, 'Carry out the task.', {
            inputKind,
            workerBrief,
            beforeWrite: () => {
              if (recipient !== 'step-1') {
                throw new Error('agent_not_in_foreground')
              }
              if (armed || (beforePaste ? ctx.writes.length > 0 : ctx.writes.length === 0)) {
                return
              }
              armed = true
              const release = holdHeadlessWriteChain(ctx.runtime, 'pty-agy')
              ctx.feed(beforePaste ? PASTE_ECHO : HEADER_REDRAW)
              interceptNextWaitScreenRead(ctx.runtime, () => {
                caughtUp = true
                recipient = 'step-2'
                release()
              })
            }
          })
        ).rejects.toThrow('agent_not_in_foreground')
        expect(caughtUp).toBe(true)
        expect(ctx.writes).toHaveLength(beforePaste ? 0 : 1)
        expect(ctx.writes.includes('\r')).toBe(false)
      } finally {
        await ctx.runtime.parts.exits.onPtyExit('pty-agy', 0)
      }
    }
  )
})
