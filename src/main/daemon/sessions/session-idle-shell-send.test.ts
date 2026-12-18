import '../emulation/xterm-env-polyfill'
import { describe, expect, it } from 'vitest'
import { Session } from './session'
import type { SubprocessHandle } from './session-subprocess-handle'

const PROMPT = '\x1b]133;A\x07$ \x1b]133;B\x07'

describe('Session.confirmShellForeground', () => {
  it('confirms an idle shell after an ordinary command from the fresh host proof', async () => {
    let emit: (data: string) => void = () => {}
    const subprocess = {
      pid: 4242,
      getForegroundProcess: () => 'zsh',
      confirmShellForeground: async () => true,
      write: () => {},
      resize: () => {},
      kill: () => {},
      forceKill: () => {},
      terminateOwnedTree: () => 'unavailable',
      signal: () => {},
      onData: (cb) => {
        emit = cb
        return { dispose: () => {} }
      },
      onExit: () => ({ dispose: () => {} }),
      dispose: () => {}
    } satisfies SubprocessHandle
    const session = new Session({
      sessionId: 'idle-shell',
      cols: 80,
      rows: 24,
      subprocess,
      shellReadySupported: false
    })
    try {
      emit(PROMPT)
      // `ls`'s start mark revokes shell ownership and its end mark never restores it.
      emit(`ls\r\n\x1b]133;C\x07README.md\r\n\x1b]133;D;0\x07${PROMPT}`)

      expect(await session.confirmShellForeground()).toBe(true)
    } finally {
      session.dispose()
    }
  })
})
