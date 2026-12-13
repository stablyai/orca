import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import {
  completeAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn
} from './antigravity-chat-sign-in'

const agy = vi.hoisted((): { spawned: unknown } => ({ spawned: undefined }))
vi.mock('@orca/process-host', () => ({ spawnProcess: () => agy.spawned }))

afterEach(() => {
  vi.restoreAllMocks()
})

const LINK =
  'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=stateVal99'

it('logs and shows why agy failed after the sign-in link', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn()
  })
  agy.spawned = child
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const owner = 'client'
  const failed = vi.fn()
  const { flowId } = startAntigravityChatSignIn(
    {
      agy: async () => ({ command: 'agy', env: {} }),
      signedIn: vi.fn(),
      afterFailedSignIn: failed
    },
    owner
  )
  child.stdout.write(`Open this link in a browser to log in with Google:\n${LINK}\n`)
  await vi.waitFor(() => expect(readAntigravityChatSignInStatus(owner).flow?.phase).toBe('waiting'))
  await completeAntigravityChatSignIn(owner, flowId, '4/0AeanS0secretCode12345')
  child.stderr.write(
    'Error: couldn\'t log in: token exchange failed: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host\n'
  )
  child.emit('close', 1, null)
  await vi.waitFor(() => expect(failed).toHaveBeenCalled())

  expect(readAntigravityChatSignInStatus(owner).flow).toMatchObject({
    phase: 'failed',
    error:
      'Google sign-in for Antigravity failed: token exchange failed: dial tcp: lookup oauth2.googleapis.com: no such host. Start sign-in again.'
  })
  expect(warn).toHaveBeenCalledOnce()
  const logged = String(warn.mock.calls[0]![0])
  expect(logged).toMatch(/^\[antigravity\] agy acp --login exited after sign-in link \(code 1\): /)
  expect(logged).toContain('no such host')
  expect(logged).not.toContain('stateVal99')
})
