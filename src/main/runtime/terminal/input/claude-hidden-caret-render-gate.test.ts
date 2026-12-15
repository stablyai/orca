import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TopoRuntimeService } from '../../topo-runtime'
import {
  AGENT_PROMPT_BRACKETED_PASTE_END,
  AGENT_PROMPT_SUBMIT,
  isCompleteAgentPromptDraft
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { isClaudePastedTextChipDraft } from '../../../../shared/agent-launch/startup/claude-pasted-text-chip'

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

<<<<<<< HEAD
async function sendToClaudePane(pasteFrames: string[]) {
  const runtime = new TopoRuntimeService()
=======
async function sendToClaudePane(pasteFrames: string[], empty = EMPTY, prompt = PROMPT) {
  const runtime = new OrcaRuntimeService()
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  const writes: { data: string; at: number }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, { launchAgent?: string; incarnationId?: string | null }>
    handles: Map<string, unknown>
    headlessTerminals: Map<string, { writeChain: Promise<void> }>
  }
  const feed = (chunk: string): void => {
    runtime.onPtyData('pty-claude', chunk, Date.now())
  }
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push({ data, at: Date.now() })
      if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
        // Each frame is its own PTY read; the second lands while the gate reads the first.
        setTimeout(() => pasteFrames.forEach(feed), 20)
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    getSize: () => ({ cols: 100, rows: 30 })
  })
  internals.registerPty('pty-claude', 'wt-claude')
  const pty = internals.ptysById.get('pty-claude')!
  pty.launchAgent = 'claude'
  pty.incarnationId = 'inc-1'
  internals.issuePtyHandle(pty)
  const [handle = ''] = internals.handles.keys()
  feed(empty)
  await internals.headlessTerminals.get('pty-claude')!.writeChain
  const send = runtime.sendTerminalAgentPrompt(handle, prompt, {
    inputKind: 'driving',
    acceptQueued: true,
    observationTimeoutMs: 0,
    requestId: 'req-claude-hidden-caret'
  })
  await vi.advanceTimersByTimeAsync(10_000)
  const result = await send
  const paste = writes.find((write) => write.data.includes(AGENT_PROMPT_BRACKETED_PASTE_END))!
  const enter = writes.find((write) => write.data === AGENT_PROMPT_SUBMIT)!
  await runtime.onPtyExit('pty-claude', 0)
  return { submit: result.prompt?.submit, pasteToEnterMs: enter.at - paste.at }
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

  it('presses Enter once the composer collapses a long paste into its chip (#65428)', async () => {
    vi.useFakeTimers()
    const { submit, pasteToEnterMs } = await sendToClaudePane(
      [CHIP_FRAME],
      CHIP_EMPTY,
      Array.from({ length: 200 }, (_, index) => `word${index}`).join(' ')
    )
    expect(submit).toMatchObject({ renderWait: 'draft' })
    expect(pasteToEnterMs).toBeLessThan(1_000)
  })

  it('presses Enter once a five-line paste shows as its `+4 lines` chip', async () => {
    vi.useFakeTimers()
    const { submit, pasteToEnterMs } = await sendToClaudePane(
      [chipFrame(4)],
      CHIP_EMPTY,
      FIVE_LINES
    )
    expect(submit).toMatchObject({ renderWait: 'draft' })
    expect(pasteToEnterMs).toBeLessThan(1_000)
  })

  it('waits out the cap on a chip whose line count is not the paste', async () => {
    vi.useFakeTimers()
    const { submit } = await sendToClaudePane([chipFrame(3)], CHIP_EMPTY, FIVE_LINES)
    expect(submit).toMatchObject({ renderWait: 'cap' })
  })

  it('waits out the cap on a chip the composer already showed before the paste', async () => {
    vi.useFakeTimers()
    const { submit } = await sendToClaudePane(
      [chipFrame(4)],
      `${CHIP_EMPTY}${chipFrame(4)}`,
      FIVE_LINES
    )
    expect(submit).toMatchObject({ renderWait: 'cap' })
  })

  it('still waits out the cap while the composer shows only part of the paste', async () => {
    vi.useFakeTimers()
    const { submit } = await sendToClaudePane([FIRST_ROW_FRAME])
    expect(submit).toMatchObject({ renderWait: 'cap' })
  })
})

describe('isCompleteAgentPromptDraft on a composer that paints its own wraps', () => {
  // Claude 2.1.316's rows for PROMPT at 40 columns (claude-2-1-316-labelled-wrapped.txt).
  const narrowDraft =
    'Refactor the login page so that it\npreserves the existing\nauthentication behavior and includes\nthe coverage report'

  it('joins rows the composer filled', () => {
    expect(isCompleteAgentPromptDraft(narrowDraft, PROMPT, 36)).toBe(true)
    expect(isCompleteAgentPromptDraft(narrowDraft, PROMPT)).toBe(false)
    expect(
      isCompleteAgentPromptDraft(`${'x'.repeat(36)}\n${'x'.repeat(14)}`, 'x'.repeat(50), 36)
    ).toBe(true)
  })

  it('keeps a break after a row with room left as a newline the prompt must have', () => {
    expect(
      isCompleteAgentPromptDraft('Refactor the\nlogin page', 'Refactor the login page', 36)
    ).toBe(false)
    expect(
      isCompleteAgentPromptDraft(`${'x'.repeat(20)}\n${'x'.repeat(30)}`, 'x'.repeat(50), 36)
    ).toBe(false)
    expect(
      isCompleteAgentPromptDraft('Refactor the\nlogin page', 'Refactor the\nlogin page', 36)
    ).toBe(true)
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
