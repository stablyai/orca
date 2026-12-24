import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it } from 'vitest'
import {
  daemonObservationEnded,
  observeDaemon,
  type DaemonObservations
} from './complete-quit-daemon-observation'

const SOCKET_PATH = 'complete-quit-observation.sock'
const TOKEN_PATH = 'complete-quit-observation.token'
const children: ChildProcess[] = []

afterEach(async () => {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode === null) {
        const exited = once(child, 'exit')
        child.stdin?.end()
        await exited
      }
    })
  )
})

async function startProcess(...args: string[]): Promise<{ child: ChildProcess; pid: number }> {
  const child = spawn(
    process.execPath,
    ['-e', 'process.stdin.resume(); process.stdout.write("ready")', '--', ...args],
    { windowsHide: true }
  )
  children.push(child)
  await once(child.stdout, 'data')
  if (child.pid === undefined) {
    throw new Error('The test process did not start')
  }
  return { child, pid: child.pid }
}

const observation = (pid: number) => ({
  pid,
  startedAtMs: null,
  launchNonce: 'observed',
  socketPath: SOCKET_PATH,
  tokenPath: TOKEN_PATH
})

it('keeps separate daemon starts that reused one PID', () => {
  const observed: DaemonObservations = new Map()
  observeDaemon(observed, observation(123))
  observeDaemon(observed, { ...observation(123), launchNonce: 'next' })
  expect(observed.size).toBe(2)
})

it('does not report a live daemon as ended when its start or nonce cannot be read', async () => {
  const { child, pid } = await startProcess('daemon-entry', SOCKET_PATH, TOKEN_PATH)
  await expect(daemonObservationEnded(observation(pid))).resolves.toBe(false)

  const exited = once(child, 'exit')
  child.stdin?.end()
  await exited
  await expect(daemonObservationEnded(observation(pid))).resolves.toBe(true)
})

it.each([
  ['another program', ['unrelated']],
  ['a newer daemon', ['daemon-entry', SOCKET_PATH, TOKEN_PATH, '--launch-nonce', 'newer']]
])('reports the observed daemon as ended once %s has its PID', async (_owner, args) => {
  const { pid } = await startProcess(...args)
  await expect(daemonObservationEnded(observation(pid))).resolves.toBe(true)
})
