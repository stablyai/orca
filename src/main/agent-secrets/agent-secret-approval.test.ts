import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserPasswordReauthMethod } from '#shared/browser/passwords/browser-passwords-types'

const { promptTouchID, showMessageBox, reauthMethod } = vi.hoisted(() => ({
  promptTouchID: vi.fn<(reason: string) => Promise<void>>(),
  showMessageBox: vi.fn<(options: unknown) => Promise<{ response: number }>>(),
  reauthMethod: vi.fn<() => Promise<BrowserPasswordReauthMethod>>()
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showMessageBox },
  systemPreferences: { promptTouchID }
}))

import { decideAgentSecretUse } from './agent-secret-approval'

const dialog = { message: 'Allow?', detail: 'Command: node app.js\nHosts: api.svc.test' }

describe('decideAgentSecretUse', () => {
  beforeEach(() => {
    promptTouchID.mockReset().mockResolvedValue(undefined)
    showMessageBox.mockReset().mockResolvedValue({ response: 1 })
    reauthMethod.mockReset().mockResolvedValue('touch-id')
  })

  it('refuses, instead of throwing, when Orca cannot tell how to ask', async () => {
    reauthMethod.mockRejectedValue(new Error('made-up lookup failure'))
    const prompt = { touchIdReason: 'let a test sign in', dialog }
    await expect(decideAgentSecretUse(prompt, reauthMethod)).resolves.toEqual({
      allowed: false,
      reason: 'unavailable'
    })
  })

  it('asks with Touch ID where it can prompt, when the prompt has a Touch ID line', async () => {
    const prompt = { touchIdReason: 'let a test send a key', dialog }
    await expect(decideAgentSecretUse(prompt, reauthMethod)).resolves.toEqual({
      allowed: true,
      via: 'touch-id'
    })
    expect(promptTouchID).toHaveBeenCalledWith('let a test send a key')
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('still refuses a Touch ID question while Touch ID is locked out', async () => {
    reauthMethod.mockResolvedValue('touch-id-unavailable')
    const prompt = { touchIdReason: 'let a test send a key', dialog }
    await expect(decideAgentSecretUse(prompt, reauthMethod)).resolves.toEqual({
      allowed: false,
      reason: 'unavailable'
    })
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it.each(['touch-id', 'touch-id-unavailable', 'none'] as const)(
    'asks a prompt without a Touch ID line with the dialog alone (%s)',
    async (method) => {
      reauthMethod.mockResolvedValue(method)
      const prompt = { touchIdReason: null, dialog }
      await expect(decideAgentSecretUse(prompt, reauthMethod)).resolves.toEqual({
        allowed: true,
        via: 'dialog'
      })
      expect(promptTouchID).not.toHaveBeenCalled()
      expect(showMessageBox).toHaveBeenCalledWith(dialog)
    }
  )

  it('takes anything but Allow in that dialog as a no', async () => {
    showMessageBox.mockResolvedValue({ response: 0 })
    await expect(
      decideAgentSecretUse({ touchIdReason: null, dialog }, reauthMethod)
    ).resolves.toEqual({
      allowed: false,
      reason: 'declined'
    })
    expect(promptTouchID).not.toHaveBeenCalled()
  })
})
