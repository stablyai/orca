import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import {
  projectTerminalVisibleLines,
  restoreProjectedComposerDraft
} from '../../../daemon/emulation/terminal-screen-projection'
import {
  getAgentPromptHeldSubmitBudgetMs,
  isHeldAgentPromptDraft
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import {
  readCopilotBarPasteDraft,
  readCopilotPromptDraftForRetry
} from '../../../../shared/terminal/input/copilot-composer-draft'
import {
  parseAgentStateRuleFiles,
  RAW_BUNDLED_AGENT_STATE_RULE_FILES
} from '../../agent-state-rules/agent-state-rules-catalog'
import {
  detectTerminalWaitBlockedReason,
  resolveAuthoritativeWaitPermission
} from '../wait/terminal-wait-detection'

const AUTOPILOT_DIALOG_LINES = [
  '╭────────────────────────────────────────────────────────────────────╮',
  '│ Enable autopilot mode                                              │',
  '│ ────────────────────────────────────────────────────────────────── │',
  '│ Autopilot execution works best with the Allow All permission       │',
  '│ policy. Assisted Permissions keep the current sandbox setting.     │',
  '│ An AI reviews each permission request and auto-approves the ones   │',
  '│ it judges safe. It can be wrong and is not a security boundary.    │',
  '│                                                                    │',
  '│ ❯ 1. Use Allow All for this session                                │',
  '│   2. Use Assisted Permissions for this session                     │',
  '│   3. Use Manual Approval for this session                          │',
  '│   4. Cancel (Esc)                                                  │',
  '│                                                                    │',
  '│ ↑/↓ to navigate · enter to select · esc to cancel                  │',
  '╰────────────────────────────────────────────────────────────────────╯'
]

describe('Copilot held paste retry and Enable autopilot mode wait detection (#44248)', () => {
  it('recognizes Copilot [Paste #1 - N lines] chips and grants a gated submit retry budget', () => {
    const prompt15 = Array.from({ length: 15 }, (_, index) => `Line ${index + 1}`).join('\n')
    expect(isHeldAgentPromptDraft('[Paste #1 - 15 lines]', prompt15, 1)).toBe(true)
    expect(isHeldAgentPromptDraft('[Paste #1 - 15 lines]', `${prompt15}\n\n`, 1)).toBe(true)
    expect(isHeldAgentPromptDraft('[Paste #2 - 15 lines]', prompt15, 1)).toBe(false)
    expect(isHeldAgentPromptDraft('[Paste #1 - 14 lines]', prompt15, 1)).toBe(false)
    expect(isHeldAgentPromptDraft('[Paste #1 - 16 lines]', prompt15, 1)).toBe(false)
    expect(isHeldAgentPromptDraft('[Paste #1 - 15 lines] extra', prompt15, 1)).toBe(false)

    expect(getAgentPromptHeldSubmitBudgetMs('linux', 'copilot', prompt15)).toBeGreaterThan(0)
    expect(getAgentPromptHeldSubmitBudgetMs('darwin', 'copilot', prompt15)).toBeGreaterThan(0)
  })

  it('extracts Copilot paste chips from framed ❯ and Copilot-scoped ┃ composers without affecting bare ┃ lines', async () => {
    const framed = new HeadlessEmulator({ cols: 120, rows: 35 })
    await framed.write(
      `\x1b[?1049h\x1b[2J\x1b[H${'─'.repeat(80)}\r\n❯ [Paste #1 - 15 lines]\r\n${'─'.repeat(80)}\r\nInteractive · Manual Approval\x1b[2;24H`
    )
    expect(projectTerminalVisibleLines(framed).draft).toBe('[Paste #1 - 15 lines]')

    const borderless = new HeadlessEmulator({ cols: 120, rows: 35 })
    await borderless.write(
      '\x1b[?1049h\x1b[2J\x1b[H ! Managed account policy is still loading. Please wait a moment and try again.\r\n┃ [Paste #1 - 68 lines]\r\n Autopilot · Manual Approval\x1b[2;24H'
    )
    // Global screen projection leaves ┃ untouched so non-Copilot panes never blank/mis-restore bare ┃ rows.
    expect(projectTerminalVisibleLines(borderless).draft).toBeUndefined()
    expect(readCopilotBarPasteDraft(borderless.getCursorLineContext())).toBe(
      '[Paste #1 - 68 lines]'
    )
    expect(readCopilotPromptDraftForRetry(undefined, borderless.getCursorLineContext())).toBe(
      '[Paste #1 - 68 lines]'
    )
    expect(readCopilotPromptDraftForRetry('typed prompt', borderless.getCursorLineContext())).toBe(
      'typed prompt'
    )
    expect(restoreProjectedComposerDraft(['────', '❯', '────', '┃', 'footer'], 'my draft')).toEqual(
      ['────', '❯ my draft', '────', '┃', 'footer']
    )

    const ordinary = new HeadlessEmulator({ cols: 120, rows: 35 })
    await ordinary.write('\x1b[2J\x1b[H┃ Table column text\x1b[1;20H')
    expect(readCopilotBarPasteDraft(ordinary.getCursorLineContext())).toBeNull()
  })

  it('detects Copilot Enable autopilot mode dialog, ignores prose, and clears once the composer repaints', () => {
    expect(() => parseAgentStateRuleFiles(RAW_BUNDLED_AGENT_STATE_RULE_FILES)).not.toThrow()

    const fullDialog = AUTOPILOT_DIALOG_LINES.join('\n')
    expect(detectTerminalWaitBlockedReason(fullDialog)).toBe('agent-interactive-prompt')
    // Even when the 12-line live tail window slices below the heading, the numbered choices + footer match.
    expect(detectTerminalWaitBlockedReason(AUTOPILOT_DIALOG_LINES.slice(-8).join('\n'))).toBe(
      'agent-interactive-prompt'
    )
    expect(
      resolveAuthoritativeWaitPermission(
        {
          waitText: fullDialog,
          waitBlockedAt: 6_000,
          title: 'GitHub Copilot',
          titleStatus: 'idle',
          titleStatusIsLive: true
        },
        { status: 'working', updatedAt: 1_000 },
        null,
        true
      )
    ).toBe('agent-interactive-prompt')

    // Repainting the Copilot composer in the same tail clears the earlier dialog even without screen-read clearing.
    const dismissedInSameTail = [
      ...AUTOPILOT_DIALOG_LINES,
      '────────────────────────────────────────────────────────────',
      '❯',
      '────────────────────────────────────────────────────────────',
      'Autopilot · Allow All'
    ].join('\n')
    expect(detectTerminalWaitBlockedReason(dismissedInSameTail)).toBeNull()
    expect(
      resolveAuthoritativeWaitPermission(
        {
          waitText: dismissedInSameTail,
          waitBlockedAt: 6_000,
          title: 'GitHub Copilot',
          titleStatus: 'idle',
          titleStatusIsLive: true
        },
        { status: 'working', updatedAt: 1_000 },
        null,
        false
      )
    ).toBeNull()

    // Prose and bulleted docs mentioning the dialog phrases must never trigger a false wait.
    expect(
      detectTerminalWaitBlockedReason(
        'Copilot shows the "Enable autopilot mode" dialog and waits for enter to select.'
      )
    ).toBeNull()
    expect(
      detectTerminalWaitBlockedReason(
        '- Use Allow All for this session\n- Use Manual Approval for this session\nPress Enter to select.'
      )
    ).toBeNull()
  })
})
