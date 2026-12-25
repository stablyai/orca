import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { AGENT_PROMPT_BRACKETED_PASTE_END } from '../../../../shared/agent-launch/startup/agent-prompt-injection'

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

type RuntimeInternals = {
  registerPty: (ptyId: string, worktreeId: string) => void
  issuePtyHandle: (pty: unknown) => void
  ptysById: Map<string, { launchAgent?: string; incarnationId?: string | null }>
  handles: Map<string, unknown>
  headlessTerminals: Map<string, { writeChain: Promise<void>; outputSequence: number }>
  readCurrentTerminalWaitScreen: (ptyId: string) => Promise<unknown>
  agentPromptWritability: {
    assertExpectedBinding: (handle: string, expected: unknown) => void
  }
}

async function createSeededRuntime(opts?: {
  echoPaste?: boolean
  launchAgent?: string
  initialChunks?: string[]
}) {
  let now = 10_000
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      if (opts?.echoPaste !== false && data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
        runtime.onPtyData('pty-agy', PASTE_ECHO, ++now)
      } else if (data === '\r') {
        runtime.onPtyData('pty-agy', TURN_START_ECHO, ++now)
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => opts?.launchAgent ?? 'agy',
    getSize: () => ({ cols: 120, rows: 40 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
  const internals = runtime as unknown as RuntimeInternals
  internals.registerPty('pty-agy', 'wt-agy')
  const pty = internals.ptysById.get('pty-agy')!
  pty.launchAgent = opts?.launchAgent ?? 'antigravity'
  pty.incarnationId = 'inc-1'
  internals.issuePtyHandle(pty)
  const [handle] = internals.handles.keys()
  const chunks = opts?.initialChunks ?? [APPROVAL_PROMPT, `\x1b[2J\x1b[H${READY_COMPOSER}`]
  for (const chunk of chunks) {
    runtime.onPtyData('pty-agy', chunk, ++now)
  }
  await internals.headlessTerminals.get('pty-agy')!.writeChain
  return {
    runtime,
    internals,
    pty,
    handle,
    writes,
    feed: (chunk: string) => runtime.onPtyData('pty-agy', chunk, ++now)
  }
}

/** Holds the headless writeChain behind a gate so a subsequent onPtyData leaves the grid lagging until released. */
function holdHeadlessWriteChain(internals: RuntimeInternals, ptyId: string): () => void {
  const state = internals.headlessTerminals.get(ptyId)!
  const gate = createDeferred()
  state.writeChain = state.writeChain.then(() => gate.promise)
  return gate.resolve
}

/** Runs a transition on the next readCurrentTerminalWaitScreen entry (inside permission catch-up). */
function interceptNextWaitScreenRead(
  internals: RuntimeInternals,
  onEnter: () => void | Promise<void>
): void {
  const original = internals.readCurrentTerminalWaitScreen.bind(internals)
  let fired = false
  internals.readCurrentTerminalWaitScreen = async (ptyId: string) => {
    const resultPromise = original(ptyId)
    if (!fired) {
      fired = true
      await onEnter()
    }
    return await resultPromise
  }
}

/** Fires right after the 5th assertWritable (the final pre-paste check after prepareWindowsAntigravityPromptWrite). */
function afterFinalPrePasteAssertWritable(internals: RuntimeInternals, onCall: () => void): void {
  const writability = internals.agentPromptWritability
  const original = writability.assertExpectedBinding.bind(writability)
  let calls = 0
  writability.assertExpectedBinding = (handle: string, expected: unknown) => {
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
        ctx.runtime.markPtyStopRequested('pty-agy'),
      expectedError: 'terminal_not_writable'
    },
    {
      label: 'PTY incarnation changed',
      mutate: (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) => {
        ctx.pty.incarnationId = 'inc-2'
      },
      expectedError: 'terminal_handle_stale'
    }
  ])(
    'refuses paste with 0 bytes written when $label during final pre-paste permission catch-up',
    async ({ mutate, expectedError }) => {
      const ctx = await createSeededRuntime()
      try {
        let hitFinalCatchUp = false
        afterFinalPrePasteAssertWritable(ctx.internals, () => {
          const release = holdHeadlessWriteChain(ctx.internals, 'pty-agy')
          ctx.feed(PASTE_ECHO)
          interceptNextWaitScreenRead(ctx.internals, () => {
            hitFinalCatchUp = true
            mutate(ctx)
            release()
          })
        })
        await expect(
          ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'hello world', { inputKind: 'driving' })
        ).rejects.toThrow(expectedError)
        expect(hitFinalCatchUp).toBe(true)
        expect(ctx.writes).toEqual([])
      } finally {
        await ctx.runtime.onPtyExit('pty-agy', 0)
      }
    }
  )

  it.each([
    {
      label: 'PTY stop requested',
      mutate: (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) =>
        ctx.runtime.markPtyStopRequested('pty-agy'),
      expectedError: 'terminal_not_writable'
    },
    {
      label: 'PTY incarnation changed',
      mutate: (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) => {
        ctx.pty.incarnationId = 'inc-2'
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
          ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'hello world', {
            inputKind: 'driving',
            beforeWrite: () => {
              beforeWriteCalls += 1
              if (beforeWriteCalls === 2) {
                const release = holdHeadlessWriteChain(ctx.internals, 'pty-agy')
                ctx.feed(HEADER_REDRAW)
                interceptNextWaitScreenRead(ctx.internals, () => {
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
        await ctx.runtime.onPtyExit('pty-agy', 0)
      }
    }
  )

  it.each([
    {
      label: 'competing user input arrives',
      duringCatchUp: async (ctx: Awaited<ReturnType<typeof createSeededRuntime>>) => {
        ctx.runtime.terminalRunFacts.recordInput('pty-agy', 'driving', 'x')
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
        const sent = await ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'Carry out the task.', {
          inputKind: 'orchestration',
          acceptQueued: true,
          observationTimeoutMs: 0,
          requestId: `req-${expectedHold}`,
          withholdSubmitOnDialog: true,
          beforeWrite: () => {
            beforeWriteCalls += 1
            if (beforeWriteCalls === 2) {
              const release = holdHeadlessWriteChain(ctx.internals, 'pty-agy')
              ctx.feed(PASTE_ECHO)
              interceptNextWaitScreenRead(ctx.internals, async () => {
                caughtUp = true
                release()
                await duringCatchUp(ctx)
                await ctx.internals.headlessTerminals.get('pty-agy')!.writeChain
              })
            }
          }
        })
        expect(caughtUp).toBe(true)
        expect(ctx.writes).toHaveLength(1)
        expect(ctx.writes.includes('\r')).toBe(false)
        expect(sent.prompt?.submit).toMatchObject({ withheldFor: expectedHold })
      } finally {
        await ctx.runtime.onPtyExit('pty-agy', 0)
      }
    }
  )

  it('still sends Enter for a worker brief once pre-submit permission catch-up proves stale tail cleared', async () => {
    const ctx = await createSeededRuntime({ echoPaste: false })
    try {
      let beforeWriteCalls = 0
      let caughtUp = false
      const sent = await ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'Carry out the task.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-clear-enter',
        withholdSubmitOnDialog: true,
        beforeWrite: () => {
          beforeWriteCalls += 1
          if (beforeWriteCalls === 2) {
            const release = holdHeadlessWriteChain(ctx.internals, 'pty-agy')
            ctx.feed(PASTE_ECHO)
            interceptNextWaitScreenRead(ctx.internals, () => {
              caughtUp = true
              release()
            })
          }
        }
      })
      expect(caughtUp).toBe(true)
      expect(ctx.writes).toHaveLength(2)
      expect(ctx.writes[1]).toBe('\r')
      expect(sent.prompt?.submit).toMatchObject({ enteredAt: expect.any(Number) })
    } finally {
      await ctx.runtime.onPtyExit('pty-agy', 0)
    }
  })

  it('skips retry Enter when PTY stop is requested during resubmit screen read', async () => {
    const frame = '─'.repeat(56)
    const inactive = '\x1b[38;2;102;102;102m'
    const reset = '\x1b[39m'
    const paintDsh = (draft: string) =>
      `\x1b[2J\x1b[1;1H  ⏺ OK\x1b[3;1H  ╭${frame}╮\x1b[4;1H  ${inactive}⌸ ${reset}❯ ${draft}\x1b[58G${inactive}⛶${reset}\x1b[5;1H  ╰${frame}╯\x1b[4;${7 + draft.length}H`
    const ctx = await createSeededRuntime({
      echoPaste: false,
      launchAgent: 'dsh',
      initialChunks: [`\x1b[?2004h\x1b[?1049h${paintDsh('')}`]
    })
    try {
      let beforeWriteCalls = 0
      let hitRetryRead = false
      // Keep the draft in the composer after the first Enter so the held-prompt retry runs holdsPrompt().
      ctx.runtime.setPtyController({
        write: (_ptyId: string, data: string) => {
          ctx.writes.push(data)
          if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
            ctx.feed(paintDsh('Retry draft'))
          }
          return true
        },
        kill: () => true,
        getForegroundProcess: async () => 'dsh',
        getSize: () => ({ cols: 120, rows: 40 })
      })

      const sent = await ctx.runtime.sendTerminalAgentPrompt(ctx.handle, 'Retry draft', {
        inputKind: 'orchestration',
        composerReady: true,
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-retry-stop',
        beforeWrite: () => {
          beforeWriteCalls += 1
          if (beforeWriteCalls === 3) {
            interceptNextWaitScreenRead(ctx.internals, () => {
              hitRetryRead = true
              ctx.runtime.markPtyStopRequested('pty-agy')
            })
          }
        }
      })
      expect(beforeWriteCalls).toBe(3)
      expect(hitRetryRead).toBe(true)
      expect(ctx.writes.filter((chunk) => chunk === '\r')).toHaveLength(1)
      expect(sent.accepted).toBe(true)
    } finally {
      await ctx.runtime.onPtyExit('pty-agy', 0)
    }
  })
})
