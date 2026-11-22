import { describe, expect, it, vi } from 'vitest'
import { nativeChatSetupAction, type NativeChatHostSetup } from './native-chat-host-setup'

describe('nativeChatSetupAction for a custom Command that exited', () => {
  it('offers Use default command, which resets the Command', () => {
    const run = vi.fn()
    const setup: NativeChatHostSetup = {
      signIn: null,
      install: null,
      resetCommand: { busy: false, run }
    }
    const action = nativeChatSetupAction('agentCommandExited', setup)
    expect(action).toMatchObject({ label: 'Use default command', primary: true, disabled: false })
    action?.onClick()
    expect(run).toHaveBeenCalledOnce()
    // Other start failures keep their own fix, never a Command reset.
    expect(nativeChatSetupAction('providerStartFailed', setup)).toBeUndefined()
  })
})
