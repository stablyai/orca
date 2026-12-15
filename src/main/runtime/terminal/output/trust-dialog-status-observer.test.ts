import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ParsedAgentStatusPayload } from '../../../../shared/agent-status/contracts/agent-status-types'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { TrustDialogStatusObserver } from './trust-dialog-status-observer'

const OMP_SETUP_WIZARD_ROWS = [
  '                      omp',
  '               Setup step 1 of 6',
  '  Sign in to your providers',
  "  Sign in to one or more providers. Press Esc when you're done.",
  '  ╭─ Select provider to login ─────────────────╮',
  '  │ ❯ ChatGPT Plus/Pro (Codex Subscription)    │',
  '  │   Anthropic (Claude Pro/Max)               │',
  '  ╰────────────────────────────────────────────╯',
  '  Up/Down select · Enter confirm · Esc skip · Ctrl+C exit setup',
  ''
]

describe('TrustDialogStatusObserver', () => {
  it('publishes a waiting startup-menu status row for an OMP pane blocked on its setup wizard', async () => {
    const emulator = new HeadlessEmulator({ cols: 100, rows: 24 })
    const chunk = OMP_SETUP_WIZARD_ROWS.join('\r\n')
    await emulator.write(chunk)
    const published: ParsedAgentStatusPayload[] = []
    let currentRow: AgentStatusIpcPayload | undefined
    const observer = new TrustDialogStatusObserver({
      getPaneAgent: () => 'omp',
      refreshForegroundAgent: async () => undefined,
      readLaunchedAgentForeground: async () => 'agent',
      getEmulator: () => emulator,
      readStatus: () => currentRow,
      publish: (_ptyId, payload) => {
        published.push(payload)
        currentRow = {
          ...payload,
          paneKey: 'pane-omp',
          connectionId: null,
          receivedAt: 1,
          stateStartedAt: 1
        }
      }
    })
    try {
      observer.observe('pty-omp', emulator, chunk)
      expect(published).toEqual([
        {
          state: 'waiting',
          agentType: 'omp',
          prompt: '',
          interactivePrompt: JSON.stringify({ startupMenu: { choices: [] } })
        }
      ])
    } finally {
      observer.forget('pty-omp')
      emulator.dispose()
    }
  })
})
