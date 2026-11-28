import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readKeychainPassword } from './generic-password'

const { security } = vi.hoisted(() => ({
  security: vi.fn<
    (
      command: string,
      args: string[],
      options: { timeout: number },
      callback: (error: Error | null, stdout: string, stderr: string) => void
    ) => { kill: () => void }
  >()
}))

vi.mock('node:child_process', () => ({ execFile: security }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  security.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('treats exit 44 as definitive absence', async () => {
  security.mockImplementation((_command, _args, _options, callback) => {
    callback(Object.assign(new Error('security failed'), { code: 44 }), '', '')
    return { kill: () => {} }
  })
  await expect(readKeychainPassword('test-service', 'test-account')).resolves.toBeNull()
})

it.each([36, 'ENOENT'])('keeps keychain error %s distinct from absence', async (code) => {
  const failure = Object.assign(new Error('item could not be found'), { code })
  security.mockImplementation((_command, _args, _options, callback) => {
    callback(failure, '', '')
    return { kill: () => {} }
  })
  await expect(readKeychainPassword('test-service', 'test-account')).rejects.toBe(failure)
})

it('logs host load and concurrent starts when the keychain read times out', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  security.mockImplementation(() => ({ kill: () => {} }))
  const read = expect(readKeychainPassword('test-service', 'test-account')).rejects.toMatchObject({
    code: 'ETIMEDOUT'
  })

  await vi.advanceTimersByTimeAsync(3_000)
  await read

  const logged = warn.mock.calls.find(([message]) => String(message).includes('[agent-readiness]'))
  expect(logged?.[1]).toMatchObject({
    what: 'keychain',
    loadAverage: expect.any(Array),
    agentStartsInFlight: expect.any(Number)
  })
})
