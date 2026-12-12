import { describe, expect, it } from 'vitest'
import { setupCompletionMarkerPrefix } from '../../../../shared/agent-launch/startup/setup-completion-marker'
import { SetupTabAutoClose, type SetupTabAutoCloseHost } from './setup-tab-auto-close'

const TOKEN = 'token-1'
const done = (status: number, token = TOKEN): string =>
  `\n${setupCompletionMarkerPrefix(token)}${status}\n`

function fixture(overrides: Partial<SetupTabAutoCloseHost> = {}) {
  const listeners = new Map<string, (data: string) => void>()
  const closed: string[] = []
  const inputListeners: ((ptyId: string) => void)[] = []
  const host: SetupTabAutoCloseHost = {
    isEnabled: () => true,
    subscribeToData: (ptyId, listener) => {
      listeners.set(ptyId, listener)
      return () => listeners.delete(ptyId)
    },
    readRecentOutput: () => undefined,
    hasUserDrivenInput: () => false,
    onUserInput: (listener) => inputListeners.push(listener),
    closeSetupTab: async (ptyId) => {
      closed.push(ptyId)
    },
    ...overrides
  }
  return {
    owner: new SetupTabAutoClose(host),
    listeners,
    closed,
    typeInto: (ptyId: string) => inputListeners.forEach((listener) => listener(ptyId))
  }
}

describe('SetupTabAutoClose', () => {
  it('closes once setup prints exit 0, and stops watching', () => {
    const { owner, listeners, closed } = fixture()
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.('installing…')
    expect(closed).toEqual([])
    listeners.get('pty')?.(done(0))
    expect(closed).toEqual(['pty'])
    expect(listeners.has('pty')).toBe(false)
  })

  it('finds a completion line printed before it armed', () => {
    const { owner, closed } = fixture({ readRecentOutput: () => `log${done(0)}` })
    owner.arm('pty', TOKEN)
    expect(closed).toEqual(['pty'])
  })

  it.each([1, 130])('keeps the tab after exit %i', (status) => {
    const { owner, listeners, closed } = fixture()
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.(done(status))
    expect(closed).toEqual([])
  })

  it('stops watching the moment the user types, so a later exit 0 keeps the tab', () => {
    const { owner, listeners, closed, typeInto } = fixture()
    owner.arm('pty', TOKEN)
    typeInto('pty')
    expect(listeners.has('pty')).toBe(false)
    expect(closed).toEqual([])
  })

  it('keeps the tab when input is already on record at completion', () => {
    const { owner, listeners, closed } = fixture({ hasUserDrivenInput: () => true })
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.(done(0))
    expect(closed).toEqual([])
  })

  it('keeps the tab when the setting went off mid-setup, and never arms when off', () => {
    let enabled = true
    const { owner, listeners, closed } = fixture({ isEnabled: () => enabled })
    owner.arm('pty', TOKEN)
    enabled = false
    listeners.get('pty')?.(done(0))
    expect(closed).toEqual([])
    owner.arm('other', TOKEN)
    expect(listeners.has('other')).toBe(false)
  })

  it('reports a succeeded setup by handle even when the user typed, for a later waiter', () => {
    const succeeded: string[] = []
    const { owner, listeners, closed } = fixture({ hasUserDrivenInput: () => true })
    owner.arm('pty', TOKEN, { handle: 'term_1', onSucceeded: (handle) => succeeded.push(handle) })
    listeners.get('pty')?.(done(0))
    expect(succeeded).toEqual(['term_1'])
    expect(closed).toEqual([])
  })

  it('closes the fresh PTY that prints a handed-out token, and only that one', () => {
    const { owner, listeners, closed } = fixture()
    owner.expect('wt', TOKEN)
    owner.adoptFreshPty('shell', 'wt')
    owner.adoptFreshPty('setup', 'wt')
    owner.adoptFreshPty('elsewhere', 'other-wt')
    expect(listeners.has('elsewhere')).toBe(false)
    listeners.get('shell')?.(done(0, 'someone-elses-token'))
    expect(closed).toEqual([])
    listeners.get('setup')?.(done(0))
    expect(closed).toEqual(['setup'])
    // The token is spent: a later PTY in the workspace is not adopted.
    owner.adoptFreshPty('later', 'wt')
    expect(listeners.has('later')).toBe(false)
  })

  it('adopts nothing when no token was handed out or the setting is off', () => {
    const { owner, listeners } = fixture({ isEnabled: () => false })
    owner.expect('wt', TOKEN)
    owner.adoptFreshPty('pty', 'wt')
    expect(listeners.has('pty')).toBe(false)
  })

  it('stops watching an exited PTY', () => {
    const { owner, listeners } = fixture()
    owner.arm('pty', TOKEN)
    owner.forget('pty')
    expect(listeners.has('pty')).toBe(false)
  })
})
