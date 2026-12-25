import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { ORCA_DISPATCH_PROMPT_LEAD_LINE } from '../../../../shared/orchestration/workers/orca-dispatch-status-prompt'

const PTY = 'pty-claude'
const BRIEF = 'one\ntwo\nthree\nfour\nfive'
const RULE = '\u2500'.repeat(100)
const IDLE_TITLE = '\x1b]0;\u2733 Claude Code\x07'
const PERMISSION_TITLE = '\x1b]0;Claude Code - action required\x07'
const BLOCKED_REPORT = '\x1b]9999;{"state":"blocked","agentType":"claude"}\x07'
// Claude's default caret: the native cursor stays hidden inside a framed box, on a painted cell.
const composer = (rows: string[]): string =>
  `\x1b[?25l\x1b[2J\x1b[H${RULE}\r\n\u276f ${rows.join('\r\n  ')}\x1b[7m \x1b[27m\r\n${RULE}\r\n  ? for shortcuts\x1b[2A\x1b[${
    rows.at(-1)!.length + 3
  }G`
// Claude wraps the typed lead line and shows the pasted brief as its chip.
const HELD_BRIEF = composer([ORCA_DISPATCH_PROMPT_LEAD_LINE, '[Pasted text #1 +4 lines]'])
const HELD_PASTE = composer(['[Pasted text #1 +4 lines]'])
const UNKNOWN_MENU =
  '\x1b[2J\x1b[HPick how to go on with this session.\r\n\u276f 1. Yes\r\n  2. No\r\n'

/** Sends the brief to an idle Claude pane, feeding `afterPaste` once it is typed. */
async function sendBrief(
  afterPaste: string[],
  {
    leadLine = ORCA_DISPATCH_PROMPT_LEAD_LINE,
    withholdSubmitOnDialog = true,
    menuBeforeEnter = false
  }: {
    leadLine?: string | null
    withholdSubmitOnDialog?: boolean
    menuBeforeEnter?: boolean
  } = {}
) {
  vi.useFakeTimers()
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the protected registration a spawned worker terminal goes through; no public seam exists.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, { launchAgent?: string }>
    handles: Map<string, unknown>
    headlessTerminals: Map<string, { writeChain: Promise<void> }>
  }
  const feed = (chunk: string): void => {
    runtime.onPtyData(PTY, chunk, Date.now())
  }
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      if (data.includes('\x1b[200~')) {
        setTimeout(() => afterPaste.forEach(feed), 20)
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    getSize: () => ({ cols: 100, rows: 30 })
  })
  internals.registerPty(PTY, 'wt-1')
  const pty = internals.ptysById.get(PTY)!
  pty.launchAgent = 'claude'
  internals.issuePtyHandle(pty)
  const [handle = ''] = internals.handles.keys()
  feed(`\x1b[?2004h${IDLE_TITLE}${composer([''])}`)
  await internals.headlessTerminals.get(PTY)!.writeChain
  const send = runtime
    .sendTerminalAgentPrompt(handle, BRIEF, {
      inputKind: 'orchestration',
      acceptQueued: true,
      observationTimeoutMs: 0,
      requestId: 'req-1',
      leadLine: leadLine ?? undefined,
      withholdSubmitOnDialog,
      beforeWrite: () => {
        if (menuBeforeEnter && writes.length > 0) {
          // The last screen check runs before the model has applied this output.
          const screen = internals.headlessTerminals.get(PTY)!
          screen.writeChain = screen.writeChain.then(() => new Promise(() => {}))
          feed(UNKNOWN_MENU)
        }
      }
    })
    .then(
      ({ prompt }) =>
        prompt?.submit && 'withheldFor' in prompt.submit ? prompt.submit.withheldFor : null,
      (error: unknown) => (error instanceof Error ? error.message : error)
    )
  await vi.advanceTimersByTimeAsync(60_000)
  const refusal = await send
  await runtime.onPtyExit(PTY, 0)
  return { entered: writes.includes('\r'), refusal }
}

describe('a permission signal that settled before Enter (#79369)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['blocked report', BLOCKED_REPORT],
    ['permission title', PERMISSION_TITLE]
  ])('presses Enter after a %s once the composer shows the brief', async (_signal, signal) => {
    expect(await sendBrief([signal, IDLE_TITLE, HELD_BRIEF])).toEqual({
      entered: true,
      refusal: null
    })
  })

  it.each([
    ['a menu the matcher does not know', [PERMISSION_TITLE, UNKNOWN_MENU, IDLE_TITLE], {}],
    [
      'that menu redrawn over the brief',
      [BLOCKED_REPORT, HELD_BRIEF, UNKNOWN_MENU, IDLE_TITLE],
      {}
    ],
    ['a composer without the brief', [BLOCKED_REPORT, IDLE_TITLE], {}],
    [
      'a menu the screen model has not applied yet',
      [BLOCKED_REPORT, IDLE_TITLE, HELD_BRIEF],
      { menuBeforeEnter: true }
    ]
  ])('withholds Enter on %s', async (_screen, afterPaste, options) => {
    expect(await sendBrief(afterPaste, options)).toEqual({
      entered: false,
      refusal: 'agent-approval-prompt'
    })
  })

  it.each([
    ['a plain send', false, 'agent_prompt_blocked'],
    ['a send that reports dialogs but is no worker brief', true, 'agent-approval-prompt']
  ])('keeps the strict rule for %s', async (_send, withholdSubmitOnDialog, refusal) => {
    expect(
      await sendBrief([PERMISSION_TITLE, IDLE_TITLE, HELD_PASTE], {
        leadLine: null,
        withholdSubmitOnDialog
      })
    ).toEqual({ entered: false, refusal })
  })
})
