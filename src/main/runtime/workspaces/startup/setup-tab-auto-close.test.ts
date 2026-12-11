import { describe, expect, it, vi } from 'vitest'
import { setupCompletionMarkerPrefix } from '../../../../shared/agent-launch/startup/setup-completion-marker'
import { SetupTabAutoClose, type SetupTabAutoCloseHost } from './setup-tab-auto-close'

const TOKEN = 'token-1'
const done = (status: number): string => `\n${setupCompletionMarkerPrefix(TOKEN)}${status}\n`

function fixture(overrides: Partial<SetupTabAutoCloseHost> = {}) {
  const listeners = new Map<string, (data: string) => void>()
  const closeSetupTab = vi.fn(async () => undefined)
  const host: SetupTabAutoCloseHost = {
    isEnabled: () => true,
    subscribeToData: (ptyId, listener) => {
      listeners.set(ptyId, listener)
      return () => listeners.delete(ptyId)
    },
    readRecentOutput: () => undefined,
    hasUserDrivenInput: () => false,
    closeSetupTab,
    ...overrides
  }
  return { owner: new SetupTabAutoClose(host), listeners, closeSetupTab }
}

describe('SetupTabAutoClose', () => {
  it('closes once setup prints exit 0', () => {
    const { owner, listeners, closeSetupTab } = fixture()
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.('installing…')
    expect(closeSetupTab).not.toHaveBeenCalled()
    listeners.get('pty')?.(done(0))
    expect(closeSetupTab).toHaveBeenCalledWith('pty')
    expect(listeners.has('pty')).toBe(false)
  })

  it('finds a completion line printed before it armed', () => {
    const { owner, closeSetupTab } = fixture({ readRecentOutput: () => `log${done(0)}` })
    owner.arm('pty', TOKEN)
    expect(closeSetupTab).toHaveBeenCalledOnce()
  })

  it.each([1, 130])('keeps the tab after exit %i', (status) => {
    const { owner, listeners, closeSetupTab } = fixture()
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.(done(status))
    expect(closeSetupTab).not.toHaveBeenCalled()
  })

  it('keeps the tab when the user typed into it', () => {
    const { owner, listeners, closeSetupTab } = fixture({ hasUserDrivenInput: () => true })
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.(done(0))
    expect(closeSetupTab).not.toHaveBeenCalled()
  })

  it('keeps the tab when the setting is off at completion, and never arms when off', () => {
    let enabled = true
    const { owner, listeners, closeSetupTab } = fixture({ isEnabled: () => enabled })
    owner.arm('pty', TOKEN)
    enabled = false
    listeners.get('pty')?.(done(0))
    expect(closeSetupTab).not.toHaveBeenCalled()
    owner.arm('other', TOKEN)
    expect(listeners.has('other')).toBe(false)
  })

  it('leaves a waited-on setup to its waiter, then closes on its exit 0 only', () => {
    const { owner, listeners, closeSetupTab } = fixture()
    owner.arm('pty', TOKEN, { deferToWaiter: true })
    // The waiter has not attached yet: closing now would make its handle stale.
    expect(listeners.has('pty')).toBe(false)
    expect(closeSetupTab).not.toHaveBeenCalled()
    owner.onWaiterSettled('pty', 1)
    expect(closeSetupTab).not.toHaveBeenCalled()
    owner.arm('pty', TOKEN, { deferToWaiter: true })
    owner.onWaiterSettled('pty', 0)
    expect(closeSetupTab).toHaveBeenCalledOnce()
  })

  it('ignores a waiter for a PTY it never armed', () => {
    const { owner, closeSetupTab } = fixture()
    owner.onWaiterSettled('pty', 0)
    expect(closeSetupTab).not.toHaveBeenCalled()
  })

  it('stops watching an exited PTY', () => {
    const { owner, listeners } = fixture()
    owner.arm('pty', TOKEN)
    owner.forget('pty')
    expect(listeners.has('pty')).toBe(false)
  })

  it('swallows a refused close', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { owner, listeners } = fixture({ closeSetupTab: () => Promise.reject(new Error('no')) })
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.(done(0))
    await Promise.resolve()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
