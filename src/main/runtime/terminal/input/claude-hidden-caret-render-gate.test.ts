import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  AGENT_PROMPT_BRACKETED_PASTE_END,
  AGENT_PROMPT_SUBMIT
} from '#shared/agent-launch/startup/agent-prompt-injection'
import { isClaudePastedTextChipDraft } from '#shared/agent-launch/startup/claude-pasted-text-chip'
import { ORCA_DISPATCH_PROMPT_LEAD_LINE } from '#shared/orchestration/workers/orca-dispatch-status-prompt'

const FIXTURES_DIR = join(__dirname, '../../__fixtures__')
const readFixture = (name: string): string => readFileSync(join(FIXTURES_DIR, name), 'utf8')
// Claude 2.1.316 at 100x30 with its simulated caret: the native cursor stays hidden, so no frame
// writes cursor-show. The draft capture extends the empty one and wraps this single-line prompt.
const EMPTY = readFixture('claude-2-1-316-default-unlabelled-empty.txt')
const SYNC_FRAME_END = '\x1b[?2026l'
const [FIRST_ROW_FRAME, WRAPPED_DRAFT_FRAME] = readFixture(
  'claude-2-1-316-default-unlabelled-middle.txt'
)
  .slice(EMPTY.length)
  .split(SYNC_FRAME_END)
  .map((frame) => `${frame}${SYNC_FRAME_END}`)
const PROMPT =
  'Refactor the login page so that it preserves the existing authentication behavior and includes the coverage report'
// Claude 2.1.346 at 100x30 (cwd renamed); the paste frame draws `[Pasted text #1]`.
const CHIP_EMPTY = readFixture('claude-2-1-346-long-paste-empty.txt')
const CHIP_FRAME = readFixture('claude-2-1-346-long-paste-chip.txt')
const FIVE_LINES = 'one\ntwo\nthree\nfour\nfive'
const chipFrame = (lines: number): string => CHIP_FRAME.replace('#1]', `#1 +${lines} lines]`)
// Claude 2.1.358 at 100x30: the empty composer, then FIVE_LINES pasted after the typed worker lead.
const WORKER_BRIEF = readFixture('claude-2-1-358-worker-brief.txt')
const WORKER_BRIEF_FRAME_AT = WORKER_BRIEF.lastIndexOf('\x1b[H')

type ClaudePaneIdentity = 'launchAgent' | 'launchCommandAgent'

function openClaudePane(pasteFrames: string[], identity: ClaudePaneIdentity) {
  const runtime = new OrcaRuntimeService()
  const writes: { data: string; at: number }[] = []
  const { records, screens } = runtime.parts
  const feed = (chunk: string): void => {
    runtime.parts.ingestion.onPtyData('pty-claude', chunk, Date.now())
  }
  runtime.parts.ptyHost.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push({ data, at: Date.now() })
      if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
        // Each frame is its own PTY read; the second lands while the gate reads the first.
        setTimeout(() => pasteFrames.forEach(feed), 20)
      }
      return true
    },
    kill: () => true,
    // `node` names no agent, so the launch command stays the pane's only identity.
    getForegroundProcess: async () => (identity === 'launchAgent' ? 'claude' : 'node'),
    getSize: () => ({ cols: 100, rows: 30 })
  })
  runtime.parts.registry.registerPty('pty-claude', 'wt-claude')
  const pty = records.ptysById.get('pty-claude')!
  pty[identity] = 'claude'
  records.terminalIdentity.setPtyIncarnationId(pty, 'inc-1')
  records.issuePtyHandle(pty)
  const [handle = ''] = records.handles.keys()
  return {
    runtime,
    feed,
    settleScreen: () => screens.headlessTerminals.get('pty-claude')!.writeChain,
    send: (prompt: string, observationSignal?: AbortSignal, leadLine?: string) =>
      runtime.parts.input.sendTerminalAgentPrompt(handle, prompt, {
        inputKind: 'driving',
        leadLine,
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-claude-hidden-caret',
        observationSignal
      }),
    readWriteTimes: () => ({
      pastedAt: writes.find((write) => write.data.includes(AGENT_PROMPT_BRACKETED_PASTE_END))?.at,
      enteredAt: writes.find((write) => write.data === AGENT_PROMPT_SUBMIT)?.at
    })
  }
}

async function sendToClaudePane(
  pasteFrames: string[],
  empty = EMPTY,
  prompt = PROMPT,
  identity: ClaudePaneIdentity = 'launchAgent',
  leadLine?: string
) {
  const pane = openClaudePane(pasteFrames, identity)
  pane.feed(empty)
  await pane.settleScreen()
  const send = pane.send(prompt, undefined, leadLine)
  await vi.advanceTimersByTimeAsync(10_000)
  const result = await send
  const { pastedAt, enteredAt } = pane.readWriteTimes()
  await pane.runtime.parts.exits.onPtyExit('pty-claude', 0)
  return { submit: result.prompt?.submit, pasteToEnterMs: enteredAt! - pastedAt! }
}

/** Sends while Claude boots: a cursor-show at 500 ms, then silence until the composer draws at 5 s. */
async function sendToBootingClaudePane(observer?: AbortController) {
  const pane = openClaudePane([FIRST_ROW_FRAME, WRAPPED_DRAFT_FRAME], 'launchCommandAgent')
  pane.runtime.parts.startupPrompts.watchLaunchComposer('pty-claude', 'claude')
  const startedAt = Date.now()
  const send = pane.send(PROMPT, observer?.signal).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(500)
  pane.feed('\x1b[?25h')
  await vi.advanceTimersByTimeAsync(2_500)
  observer?.abort()
  await vi.advanceTimersByTimeAsync(2_000)
  pane.feed(EMPTY)
  await vi.advanceTimersByTimeAsync(20_000)
  const result = await send
  const { pastedAt, enteredAt } = pane.readWriteTimes()
  await pane.runtime.parts.exits.onPtyExit('pty-claude', 0)
  return { result, pastedAt: pastedAt! - startedAt, enteredAt: enteredAt! - startedAt }
}

describe('Claude render gate with its simulated caret (#62583)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('presses Enter once the composer shows the whole wrapped paste, without a cursor-show frame', async () => {
    vi.useFakeTimers()
    const { submit, pasteToEnterMs } = await sendToClaudePane([
      FIRST_ROW_FRAME,
      WRAPPED_DRAFT_FRAME
    ])
    expect(submit).toMatchObject({ renderWait: 'draft' })
    expect(pasteToEnterMs).toBeLessThan(1_000)
  })

  it('waits for the paste when only the launch command names Claude (#14505)', async () => {
    vi.useFakeTimers()
    const { submit } = await sendToClaudePane(
      [FIRST_ROW_FRAME],
      EMPTY,
      PROMPT,
      'launchCommandAgent'
    )
    expect(submit).toMatchObject({ renderWait: 'cap' })
  })

  it('holds the paste and its Enter until a booting Claude draws its composer (#14505)', async () => {
    vi.useFakeTimers()
    const { result, pastedAt, enteredAt } = await sendToBootingClaudePane()
    expect(pastedAt).toBeGreaterThanOrEqual(5_000)
    expect(enteredAt).toBeGreaterThan(pastedAt)
    expect(result).toMatchObject({ prompt: { submit: { renderWait: 'draft' } } })
  })

  it('still submits when the caller disconnects while Claude boots', async () => {
    vi.useFakeTimers()
    const { pastedAt, enteredAt } = await sendToBootingClaudePane(new AbortController())
    expect(pastedAt).toBeGreaterThanOrEqual(5_000)
    expect(enteredAt).toBeGreaterThan(pastedAt)
  })

  it('presses Enter once a worker brief shows as a chip after its typed lead', async () => {
    vi.useFakeTimers()
    const { submit } = await sendToClaudePane(
      [WORKER_BRIEF.slice(WORKER_BRIEF_FRAME_AT)],
      WORKER_BRIEF.slice(0, WORKER_BRIEF_FRAME_AT),
      FIVE_LINES,
      'launchAgent',
      ORCA_DISPATCH_PROMPT_LEAD_LINE
    )
    expect(submit).toMatchObject({ renderWait: 'draft' })
  })

  it('waits out the cap on a chip whose line count is not the paste', async () => {
    vi.useFakeTimers()
    const { submit } = await sendToClaudePane([chipFrame(3)], CHIP_EMPTY, FIVE_LINES)
    expect(submit).toMatchObject({ renderWait: 'cap' })
  })

  it('still waits out the cap while the composer shows only part of the paste', async () => {
    vi.useFakeTimers()
    const { submit } = await sendToClaudePane([FIRST_ROW_FRAME])
    expect(submit).toMatchObject({ renderWait: 'cap' })
  })
})

describe('isClaudePastedTextChipDraft', () => {
  it('takes a chip only when it counts every line break of the prompt', () => {
    // Claude 2.1.346 drew `+5 lines` for five lines with a trailing break.
    const fiveLines = 'one\ntwo\nthree\nfour\nfive\n'
    expect(isClaudePastedTextChipDraft('[Pasted text #1 +5 lines]', fiveLines)).toBe(true)
    expect(isClaudePastedTextChipDraft('[Pasted text #1 +4 lines]', fiveLines)).toBe(false)
    expect(isClaudePastedTextChipDraft('[Pasted text #1]', fiveLines)).toBe(false)
    expect(isClaudePastedTextChipDraft('[Pasted text #1 +4 lines]', FIVE_LINES)).toBe(true)
    expect(isClaudePastedTextChipDraft('[Pasted text #1]', 'one line')).toBe(true)
  })
})
