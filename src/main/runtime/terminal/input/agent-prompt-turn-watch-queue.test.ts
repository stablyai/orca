import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'

const COMPOSER = '\x1b[?2004h\x1b[?1049h› Ask Codex to do anything\r\n'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Two receipt sends to an idle Codex terminal: the first is submitted and the second is being written. */
async function twoWatchedPrompts() {
  vi.useFakeTimers()
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'codex',
    getSize: () => ({ cols: 100, rows: 30 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected registration a terminal goes through, plus the activity reader the turn watch polls; no public seam exists.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, { foregroundAgent: string | null }>
    handles: Map<string, unknown>
    getAgentPromptActivity: () => AgentPromptActivity
  }
  internals.registerPty('pty-1', 'wt-1')
  runtime.onPtyData('pty-1', COMPOSER, 1)
  const pty = internals.ptysById.get('pty-1')!
  pty.foregroundAgent = 'codex'
  internals.issuePtyHandle(pty)
  const [handle] = internals.handles.keys()
  let activity: AgentPromptActivity = {
    generation: 0,
    permissionSequence: 0,
    workingSequence: 0,
    explicitWorkingStartedAt: null,
    outputSequence: 0,
    status: 'idle'
  }
  vi.spyOn(internals, 'getAgentPromptActivity').mockImplementation(() => activity)
  const send = (text: string) => {
    const settled: { stages?: string[] } = {}
    void runtime
      .sendTerminalAgentPrompt(handle!, text, {
        inputKind: 'driving',
        acceptQueued: true,
        observationTimeoutMs: 60_000,
        requestId: text
      })
      .then((result) => (settled.stages = result.prompt?.stages))
    return settled
  }
  const report = async (next: Partial<AgentPromptActivity>): Promise<void> => {
    activity = { ...activity, ...next }
    await vi.advanceTimersByTimeAsync(100)
  }
  const first = send('first')
  const second = send('second')
  await vi.advanceTimersByTimeAsync(10_000)
  const finishSecondWrite = () => vi.advanceTimersByTimeAsync(10_000)
  return { runtime, writes, first, second, report, finishSecondWrite }
}

const STARTED = ['input_accepted', 'turn_started']

// #57417: a long --wait-submit held every later prompt to its terminal.
it('writes a later prompt while an earlier one still watches for its turn', async () => {
  const { runtime, writes, first, second, finishSecondWrite } = await twoWatchedPrompts()
  await finishSecondWrite()

  expect(writes).toEqual(['\x1b[200~first\x1b[201~', '\r', '\x1b[200~second\x1b[201~', '\r'])
  expect([first.stages, second.stages]).toEqual([undefined, undefined])
  await runtime.onPtyExit('pty-1', 0)
})

const TITLE = { workingSequence: 1 }
const HOOK = { explicitWorkingStartedAt: 1_000 }

it.each([
  ['title then hook, both after', TITLE, HOOK, false],
  ['hook then title, both after', HOOK, TITLE, false],
  ['title then hook, either side of', TITLE, HOOK, true],
  ['hook then title, either side of', HOOK, TITLE, true]
])(
  'credits a turn shown by its %s the second Enter to the first prompt only',
  async (_order, startsWith, thenReports, entersBetween) => {
    const { runtime, first, second, report, finishSecondWrite } = await twoWatchedPrompts()
    if (!entersBetween) {
      await finishSecondWrite()
    }
    await report({ ...startsWith, status: 'working' })
    if (entersBetween) {
      await finishSecondWrite()
    }
    await report(thenReports)
    expect([first.stages, second.stages]).toEqual([STARTED, undefined])

    // The agent takes the queued prompt without going idle, so only its hook marks the new turn.
    await report({ explicitWorkingStartedAt: 2_000 })
    expect(second.stages).toEqual(STARTED)
    await runtime.onPtyExit('pty-1', 0)
  }
)
