import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import { cancelCursorAgentLogin, runCursorAgentLogin } from './cursor-login-process'

class FakeLogin extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  killed = false
  kill(): boolean {
    this.killed = true
    this.emit('close', null)
    return true
  }
}

it('releases a sign-in that is still waiting when cancelled', async () => {
  const child = new FakeLogin()
  const pending = runCursorAgentLogin({
    openUrl: async () => undefined,
    spawn: () => child
  })
  cancelCursorAgentLogin()
  await expect(pending).rejects.toThrow('Cursor sign-in did not finish.')
  expect(child.killed).toBe(true)
})
