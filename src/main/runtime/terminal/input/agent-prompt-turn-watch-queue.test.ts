import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'

const COMPOSER = '\x1b[?2004h\x1b[?1049h› Ask Codex to do anything\r\n'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

type TwoPromptsOptions = {
  agent?: 'codex' | 'dsh'
  secondWatchesTurn?: boolean
  readDraft?: (writes: readonly string[]) => string | undefined
}

/** Two sends to an idle agent terminal: the first awaits its receipt and the second is being written. */
async function twoWatchedPrompts({
  agent = 'codex',
  secondWatchesTurn = true,
  readDraft = () => undefined
}: TwoPromptsOptions = {}) {
  vi.useFakeTimers()
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => agent,
    getSize: () => ({ cols: 100, rows: 30 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected registration a terminal goes through, plus the activity reader the turn watch polls; no public seam exists.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, { foregroundAgent: string | null }>
    handles: Map<string, unknown>
    getAgentPromptActivity: () => AgentPromptActivity
    heldPromptDrafts: { read: () => Promise<string | undefined> }
  }
  internals.registerPty('pty-1', 'wt-1')
  runtime.onPtyData('pty-1', COMPOSER, 1)
  const pty = internals.ptysById.get('pty-1')!
  pty.foregroundAgent = agent
  internals.issuePtyHandle(pty)
  const [handle] = internals.handles.keys()
  let activity: AgentPromptActivity = {
    generation: 0,
    permissionSequence: 0,
    workingSequence: 0,
    explicitWorkingStartedAt: null,
    explicitRestedAt: null,
    outputSequence: 0,
    status: 'idle'
  }
  vi.spyOn(internals, 'getAgentPromptActivity').mockImplementation(() => activity)
  vi.spyOn(internals.heldPromptDrafts, 'read').mockImplementation(async () => readDraft(writes))
  const send = (text: string, watchesTurn = true) => {
    const settled: { accepted?: boolean; stages?: string[] } = {}
    void runtime
      .sendTerminalAgentPrompt(handle!, text, {
        inputKind: 'driving',
        ...(watchesTurn
          ? { acceptQueued: true, observationTimeoutMs: 60_000, requestId: text }
          : {})
      })
      .then((result) =>
        Object.assign(settled, { accepted: result.accepted, stages: result.prompt?.stages })
      )
    return settled
  }
  const report = async (next: Partial<AgentPromptActivity>): Promise<void> => {
    activity = { ...activity, ...next }
    await vi.advanceTimersByTimeAsync(100)
  }
  const first = send('first')
  const second = send('second', secondWatchesTurn)
  await vi.advanceTimersByTimeAsync(10_000)
  const finishSecondWrite = () => vi.advanceTimersByTimeAsync(10_000)
  return { runtime, writes, first, second, send, report, finishSecondWrite }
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

// Child work can hold the title at 'working' while the main agent rests.
it('credits each later prompt whose turn shows only a hook start after one with no hook', async () => {
  const { runtime, first, second, send, report, finishSecondWrite } = await twoWatchedPrompts()
  await finishSecondWrite()
  await report({ ...TITLE, status: 'working' })
  expect([first.stages, second.stages]).toEqual([STARTED, undefined])

  await report({ explicitRestedAt: 1_500 })
  await report({ explicitWorkingStartedAt: 2_000, explicitRestedAt: null })
  expect(second.stages).toEqual(STARTED)

  await report({ explicitWorkingStartedAt: null, explicitRestedAt: 2_500 })
  const third = send('third')
  await vi.advanceTimersByTimeAsync(10_000)
  await report({ explicitWorkingStartedAt: 3_000, explicitRestedAt: null })
  expect(third.stages).toEqual(STARTED)
  await runtime.onPtyExit('pty-1', 0)
})

it('credits a prompt written after the last turn was credited, though no hook reported its end', async () => {
  const { runtime, second, send, report, finishSecondWrite } = await twoWatchedPrompts()
  await finishSecondWrite()
  await report({ ...TITLE, status: 'working' })
  await report({ workingSequence: 2 })
  expect(second.stages).toEqual(STARTED)

  const third = send('third')
  await vi.advanceTimersByTimeAsync(10_000)
  await report({ explicitWorkingStartedAt: 3_000 })
  expect(third.stages).toEqual(STARTED)
  await runtime.onPtyExit('pty-1', 0)
})

it('credits a new title edge between turns to the later prompt', async () => {
  const { runtime, second, report, finishSecondWrite } = await twoWatchedPrompts()
  await finishSecondWrite()
  await report({ ...HOOK, status: 'working' })
  await report({ explicitWorkingStartedAt: null, explicitRestedAt: 1_500, status: 'idle' })
  await report({ workingSequence: 1, explicitWorkingStartedAt: null, status: 'working' })
  expect(second.stages).toEqual(STARTED)
  await runtime.onPtyExit('pty-1', 0)
})

it("keeps pressing Enter for a held second draft while the first prompt's turn starts", async () => {
  const { runtime, writes, first, report } = await twoWatchedPrompts({
    agent: 'dsh',
    readDraft: (sent) => (sent.includes('\x1b[200~second\x1b[201~') ? 'second' : undefined)
  })
  await report({ ...TITLE, ...HOOK, status: 'working' })
  const written = writes.length
  await vi.advanceTimersByTimeAsync(3_000)

  expect(first.stages).toEqual(STARTED)
  expect(writes.length).toBeGreaterThan(written)
  await runtime.onPtyExit('pty-1', 0)
})

it("does not take the first prompt's turn as a plain send's own", async () => {
  const { runtime, first, second, report, finishSecondWrite } = await twoWatchedPrompts({
    secondWatchesTurn: false
  })
  await finishSecondWrite()
  await report({ ...TITLE, ...HOOK, status: 'working' })
  expect([first.stages, second.accepted]).toEqual([STARTED, undefined])

  // Sent behind a running turn, its delivery shows as output, as a send to a busy agent's does.
  await report({ outputSequence: 1 })
  expect(second.accepted).toBe(true)
  await runtime.onPtyExit('pty-1', 0)
})
