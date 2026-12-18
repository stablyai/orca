import { describe, expect, it } from 'vitest'
import { AGENT_PROMPT_BRACKETED_PASTE_END } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

const TASK = 'first paragraph of the task\n\nsecond paragraph of the task'
/** OMP 19.5's default editor at 100 columns: `╰─ ` leads its first row, three blanks the rest. */
const editor = (text: string): string =>
  `\x1b[H\x1b[2J\x1b[20;1H╰─ ${text.replaceAll('\n', '\r\n   ')}`
/** A program's status report. */
const report = (state: string, app = 'omp'): string => `\x1b]7501;state=${state}:app=${app}\x1b\\`
/** A program leaving the terminal: it drops its report, then the shell titles the terminal again. */
const LEFT = '\x1b]7501;state=clear\x1b\\\x1b]0;C:\\WINDOWS\\system32\\cmd.exe\x07'
const HOLDING_TASK = editor(TASK)
const TOOK_TASK = editor('') + report('working')

async function startOmpPane(onEnter?: (bareEnters: number) => string | undefined) {
  // OMP takes the pasted text while starting up but not the Enter written with it.
  const pane = await startHeldPromptPane({
    agent: 'omp',
    idleScreen: editor(''),
    afterPaste: HOLDING_TASK,
    onEnter
  })
  let retry: Promise<void> | undefined
  return {
    ...pane,
    retry: () => retry,
    send: ({
      inputKind = 'launch',
      composerReady = true
    }: { inputKind?: 'launch' | 'driving'; composerReady?: boolean } = {}) =>
      pane.send(TASK, {
        inputKind,
        composerReady,
        onHeldPromptRetry: (heldPromptRetry) => {
          retry = heldPromptRetry
        }
      })
  }
}

const takesSecondEnter = (bareEnters: number): string | undefined =>
  bareEnters === 1 ? TOOK_TASK : undefined

describe('OMP gated submit retry', () => {
  it('presses Enter again after the send when OMP kept the task in its editor, and stops once it is taken', async () => {
    const pane = await startOmpPane(takesSecondEnter)
    try {
      expect((await pane.send()).accepted).toBe(true)
      // The first Enter still shares the paste's write, which is how OMP reads a submitted paste.
      expect(pane.writes[0]).toContain(`${AGENT_PROMPT_BRACKETED_PASTE_END}\r`)
      expect(pane.bareEnters()).toBe(0)
      await pane.retry()
      expect(pane.bareEnters()).toBe(1)
    } finally {
      await pane.exit()
    }
  })

  // OMP reports idle before it lifts its submit gate, so an idle report does not mean Enter is live yet.
  it('presses Enter again for an OMP that reported idle while still starting', async () => {
    const pane = await startOmpPane(takesSecondEnter)
    try {
      await pane.paint(report('idle'))
      expect((await pane.send()).accepted).toBe(true)
      await pane.retry()
      expect(pane.bareEnters()).toBe(1)
    } finally {
      await pane.exit()
    }
  })

  // The terminal keeps its turn count when a program leaves, so the count says nothing about the OMP starting now.
  it.each(['omp', 'claude'])(
    'presses Enter again for an OMP starting in a terminal where %s ran a turn and left',
    async (app) => {
      const pane = await startOmpPane(takesSecondEnter)
      try {
        await pane.paint(report('working', app) + report('done', app) + LEFT)
        expect((await pane.send()).accepted).toBe(true)
        await pane.retry()
        expect(pane.bareEnters()).toBe(1)
      } finally {
        await pane.exit()
      }
    }
  )

  // A running OMP hands some prompts back to its editor on purpose (a bare slash, `!cmd` while busy).
  it('leaves a prompt a running OMP kept in its editor after a non-launch send', async () => {
    const pane = await startOmpPane(takesSecondEnter)
    try {
      await pane.paint(report('working') + report('done'))
      expect((await pane.send({ inputKind: 'driving' })).accepted).toBe(true)
      expect(pane.retry()).toBeUndefined()
      expect(pane.bareEnters()).toBe(0)
    } finally {
      await pane.exit()
    }
  })

  // An automation or reused-pane launch sends into an OMP already running, which a fresh-launch retry must not resend into.
  it('leaves a prompt a running OMP kept in its editor after a launch send into the running pane', async () => {
    const pane = await startOmpPane(takesSecondEnter)
    try {
      await pane.paint(report('working') + report('done'))
      expect((await pane.send({ composerReady: false })).accepted).toBe(true)
      expect(pane.retry()).toBeUndefined()
      expect(pane.bareEnters()).toBe(0)
    } finally {
      await pane.exit()
    }
  })

  // A busy OMP steers or queues the send, with no new turn edge to end a retry on.
  it('leaves an OMP in a turn alone, even with the task in its editor', async () => {
    const pane = await startOmpPane(() => TOOK_TASK)
    try {
      await pane.paint(report('working'))
      expect((await pane.send()).accepted).toBe(true)
      expect(pane.retry()).toBeUndefined()
      expect(pane.bareEnters()).toBe(0)
    } finally {
      await pane.exit()
    }
  })
})
