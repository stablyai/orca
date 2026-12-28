import { expect, it, vi } from 'vitest'
import {
  hasClaudeStartupNotice,
  showsClaudeComposer,
  waitPastClaudeStartupNotices
} from './claude-startup-notice'

const RULE = '\u2500'.repeat(40)
// Claude Code 2.1.335 on a worker host, the brief typed under the notice.
const NOTICE = [
  'Autocompact now defaults to 400k tokens',
  'Auto will now compact near 400k tokens instead of 1M.',
  '\u276f Apply (all models)',
  '  Apply (Opus 5.5 only)',
  '  Keep 1M',
  '\u2026ease carry out this task. [Pasted text #1 +67 lines]',
  '\u2191/\u2193 to choose \u00b7 Esc to close \u00b7 Closes in 1s'
]
// Claude Code 2.1.337, idle at its prompt.
const PROMPT = [
  '\u25d0 medium \u00b7 /effort',
  RULE,
  '\u276f',
  RULE,
  '  \u23f5\u23f5 auto mode on (shift+tab to cycle)'
]

it('types only at the Claude prompt, and closes only notices that offer nothing but Esc to close', () => {
  expect(hasClaudeStartupNotice(NOTICE)).toBe(true)
  expect(showsClaudeComposer(NOTICE)).toBe(false)
  expect(showsClaudeComposer(PROMPT)).toBe(true)
  expect(hasClaudeStartupNotice(PROMPT)).toBe(false)
  // Screens that ask to confirm or cancel (trust, permission, bypass mode) are never answered.
  for (const footer of [
    'Enter to confirm \u00b7 Esc to cancel',
    '\u2191/\u2193 to choose \u00b7 Enter to confirm \u00b7 Esc to close'
  ]) {
    expect(
      hasClaudeStartupNotice(['Switch to bypass permissions?', '\u276f Yes', '  No', footer])
    ).toBe(false)
  }
})

it('keeps waiting while the pane shows only the launch line, then starts at the prompt', async () => {
  // Claude draws its prompt only after the first readiness wait has already settled.
  let waits = 0
  const runtime = {
    parts: {
      agents: { readLaunchedAgentForeground: vi.fn(async () => 'agent' as const) },
      queries: {
        readTerminal: vi.fn(async () => ({
          handle: 'term-claude',
          status: 'running' as const,
          nextCursor: '0',
          source: 'screen' as const,
          tail: waits > 1 ? PROMPT : ['$ claude --model opus'],
          truncated: false
        }))
      },
      input: {
        waitForTerminal: vi.fn(),
        sendTerminal: vi.fn(async () => ({
          handle: 'term-claude',
          accepted: true,
          bytesWritten: 0
        }))
      },
      output: { subscribeToTerminalData: () => () => {} },
      records: { getTerminalPtyIdForHandle: () => null }
    }
  }
  const wait = vi.fn(async () => {
    waits += 1
    return {
      handle: 'term-claude',
      condition: 'tui-idle' as const,
      satisfied: true,
      status: 'running' as const,
      exitCode: null
    }
  })

  const ready = await waitPastClaudeStartupNotices(
    runtime,
    'term-claude',
    'claude',
    10_000,
    undefined,
    wait
  )

  expect(ready.satisfied).toBe(true)
  expect(runtime.parts.input.sendTerminal).not.toHaveBeenCalled()
})
