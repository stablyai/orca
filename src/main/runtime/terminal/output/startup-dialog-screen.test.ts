import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { parseApprovalFromStatus } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { startupDialogPrompt } from './startup-dialog-screen'

const CODEX_TRUST_ROWS = [
  '  Folder access',
  '  /home/user/scratch',
  '  Trust this folder? Codex can read, edit, and run files here, subject to your permission',
  '  settings. Folder settings can run code automatically, even without a model request. Continue',
  '  only if you trust these files. Your trust decision will be saved.',
  '',
  '› 1. Trust and continue',
  '  2. Back to Agent Command Center',
  ''
]

async function codexTrustScreen(footer: string): Promise<HeadlessEmulator> {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 24 })
  await emulator.write([...CODEX_TRUST_ROWS, `  ${footer}`, ''].join('\r\n'))
  return emulator
}

function cardLabels(prompt: string | undefined): string[] | undefined {
  return parseApprovalFromStatus(prompt)?.options.map((option) => option.label)
}

describe('startupDialogPrompt', () => {
  // Codex 0.172's startup folder trust ends on `esc back` (#52010).
  it('reads the Codex 0.172 folder-trust screen as an aimed trust card', async () => {
    const emulator = await codexTrustScreen('enter continue · esc back')
    try {
      const card = startupDialogPrompt(emulator, 'codex')
      expect(card).toEqual({
        prompt: JSON.stringify({ folderTrust: { trustSend: '\r', escBack: true } }),
        aimed: true
      })
      // Esc here returns to the Command Center without quitting Codex, so it must not read Exit.
      expect(cardLabels(card?.prompt)).toEqual(['Trust folder', 'Deny'])
    } finally {
      emulator.dispose()
    }
  })

  it('keeps the older `esc quit` trust card unchanged, labelled Exit', async () => {
    const emulator = await codexTrustScreen('enter continue · esc quit')
    try {
      const card = startupDialogPrompt(emulator, 'codex')
      expect(card).toEqual({
        prompt: JSON.stringify({ folderTrust: { trustSend: '\r' } }),
        aimed: true
      })
      expect(cardLabels(card?.prompt)).toEqual(['Trust folder', 'Exit'])
    } finally {
      emulator.dispose()
    }
  })

  // Mid-session pickers end `enter confirm · esc back`; only `continue` marks the startup trust screen.
  it('does not read an `enter confirm · esc back` picker as a startup dialog', async () => {
    const emulator = await codexTrustScreen('enter confirm · esc back')
    try {
      expect(startupDialogPrompt(emulator, 'codex')).toBeNull()
    } finally {
      emulator.dispose()
    }
  })
})
