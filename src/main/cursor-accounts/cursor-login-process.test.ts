import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import {
  cancelCursorAgentLogin,
  completeLoginUrls,
  runCursorAgentLogin
} from './cursor-login-process'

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

it('does not accept a cancelled sign-in that exits 0', async () => {
  const child = new FakeLogin()
  child.kill = () => {
    child.killed = true
    child.emit('close', 0)
    return true
  }
  const pending = runCursorAgentLogin({
    openUrl: async () => undefined,
    spawn: () => child
  })
  cancelCursorAgentLogin()
  await expect(pending).rejects.toThrow('Cursor sign-in did not finish.')
})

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

it('does not open a buffered sign-in URL after cancellation', async () => {
  const child = new FakeLogin()
  const urls: string[] = []
  const pending = runCursorAgentLogin({
    openUrl: async (url) => {
      urls.push(url)
    },
    spawn: () => child
  })
  child.stdout.emit('data', Buffer.from('https://cursor.com/login?token=abc'))
  cancelCursorAgentLogin()
  await expect(pending).rejects.toThrow('Cursor sign-in did not finish.')
  expect(urls).toEqual([])
})

it('opens a sign-in URL only after the chunk that finishes it', async () => {
  const child = new FakeLogin()
  const urls: string[] = []
  const pending = runCursorAgentLogin({
    openUrl: async (url) => {
      urls.push(url)
    },
    spawn: () => child
  })
  child.stdout.emit('data', Buffer.from('open https://cursor.com/login?tok'))
  expect(urls).toEqual([])
  expect(completeLoginUrls('https://cursor.com/login?tok').rest).toBe(
    'https://cursor.com/login?tok'
  )
  child.stdout.emit('data', Buffer.from('en=abc\n'))
  expect(urls).toEqual(['https://cursor.com/login?token=abc'])
  child.emit('close', 0)
  await pending
})

it('stops the sign-in when the browser cannot be opened', async () => {
  const child = new FakeLogin()
  const pending = runCursorAgentLogin({
    openUrl: async () => {
      throw new Error('no browser')
    },
    spawn: () => child
  })
  child.stdout.emit('data', Buffer.from('https://cursor.com/login\n'))
  await expect(pending).rejects.toThrow('Cursor sign-in did not finish.')
  expect(child.killed).toBe(true)
})

class StubbornLogin extends EventEmitter {
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  signals: string[] = []
  kill(signal?: NodeJS.Signals): boolean {
    const sent = signal ?? 'SIGTERM'
    this.signals.push(sent)
    if (sent === 'SIGKILL') {
      this.emit('close', null)
    }
    return true
  }
}

it('escalates a timed-out sign-in to SIGKILL', async () => {
  const child = new StubbornLogin()
  const pending = runCursorAgentLogin({
    openUrl: async () => undefined,
    timeoutMs: 20,
    killAfterMs: 20,
    spawn: () => child
  })
  await expect(pending).rejects.toThrow('Cursor sign-in did not finish.')
  expect(child.signals).toEqual(['SIGTERM', 'SIGKILL'])
})
