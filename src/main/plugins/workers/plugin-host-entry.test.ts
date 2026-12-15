import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginEvent } from '../../../shared/plugins/frames/plugin-protocol'
import {
  PLUGIN_WORKER_SHUTDOWN_GRACE_MS,
  WORKER_EVENTS
} from '../../../shared/plugins/workers/plugin-host-protocol'
import { pluginWorkerForkOptions } from './parent-process/plugin-worker-env'

// Stands in for Electron main: forks the worker as production does and relays to the test.
const PARENT_SOURCE = `
import { fork } from 'node:child_process'
const options = ${JSON.stringify(pluginWorkerForkOptions({}, true))}
const child = fork(process.argv[2], [], {
  ...options,
  execArgv: ['--import', 'tsx'],
  serialization: 'advanced',
  env: { ...process.env, ...options.env }
})
child.stdout.resume()
child.stderr.resume()
child.on('message', (message) => process.send({ workerPid: child.pid, event: message.event }))
process.on('message', (message) => child.send(message))
`

const RECORD_EXIT = `process.on('exit', (code) => writeFileSync(process.env.EXIT_MARKER, String(code)))`

// Busy past the parent's death, so its next send races the IPC EOF the worker has not read yet.
const SEND_AFTER_PARENT_DEATH_PLUGIN = `
import { existsSync, writeFileSync } from 'node:fs'
let orca
export default function activate(api) {
  orca = api
  ${RECORD_EXIT}
  setTimeout(() => {
    const deadline = Date.now() + 5000
    while (!existsSync(process.env.PARENT_KILLED) && Date.now() < deadline) {}
    orca.log('parent is gone')
  })
}
export async function deactivate() {
  orca.log('stopping child')
  process.stdout.write('stopping child\\n')
  process.stderr.write('stopping child\\n')
  // Gives a write to a closed pipe time to raise its EPIPE before deactivate returns.
  await new Promise((r) => setTimeout(r, 50))
  let outcome = 'answered'
  try {
    await orca.storage.get('state')
  } catch (error) {
    outcome = error.code
  }
  writeFileSync(process.env.CLEANUP_MARKER, outcome)
}
`

// The parent never answers, so the call is still in flight when it dies.
const IN_FLIGHT_CALL_PLUGIN = `
import { writeFileSync } from 'node:fs'
let pending
export default function activate(orca) {
  ${RECORD_EXIT}
  pending = orca.storage.get('state').then(() => 'answered', (error) => error.code)
}
export async function deactivate() {
  writeFileSync(process.env.CLEANUP_MARKER, await pending)
}
`

const CLEAN_SHUTDOWN_PLUGIN = `
import { writeFileSync } from 'node:fs'
export default function activate() {
  ${RECORD_EXIT}
}
export function deactivate() {
  writeFileSync(process.env.CLEANUP_MARKER, 'deactivated')
}
`

// Blocks the event loop after becoming ready so IPC disconnect cannot run deactivate or exit.
const BLOCKED_EVENT_LOOP_PLUGIN = `
import { writeFileSync } from 'node:fs'
export default function activate() {
  ${RECORD_EXIT}
  setTimeout(() => {
    writeFileSync(process.env.BLOCKED_MARKER, '1')
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {}
  })
}
`

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

describe('plugin host entry after its parent dies', () => {
  let dir = ''
  let workerPid: number | undefined
  let parent: ChildProcess | undefined

  afterEach(async () => {
    parent?.kill('SIGKILL')
    if (workerPid !== undefined) {
      try {
        process.kill(workerPid, 'SIGKILL')
      } catch {
        // Already exited.
      }
    }
    workerPid = undefined
    await rm(dir, { recursive: true, force: true })
  })

  async function startReadyWorker(pluginSource: string) {
    dir = await mkdtemp(join(tmpdir(), 'orca-plugin-host-entry-'))
    await writeFile(join(dir, 'index.mjs'), pluginSource)
    await writeFile(join(dir, 'parent.mjs'), PARENT_SOURCE)
    const markers = {
      blocked: join(dir, 'blocked-marker'),
      cleanup: join(dir, 'cleanup-marker'),
      exit: join(dir, 'exit-marker'),
      parentKilled: join(dir, 'parent-killed')
    }
    const intermediate = fork(
      join(dir, 'parent.mjs'),
      [resolve('src/main/plugins/workers/plugin-host-entry.ts')],
      {
        env: {
          ...process.env,
          BLOCKED_MARKER: markers.blocked,
          CLEANUP_MARKER: markers.cleanup,
          EXIT_MARKER: markers.exit,
          PARENT_KILLED: markers.parentKilled
        },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc']
      }
    )
    parent = intermediate
    const ready = new Promise<void>((settle) => {
      intermediate.on('message', (message: { workerPid: number; event?: string }) => {
        workerPid = message.workerPid
        if (message.event === WORKER_EVENTS.ready) {
          settle()
        }
      })
    })
    intermediate.send(
      pluginEvent(WORKER_EVENTS.init, {
        pluginId: 'test.plugin',
        pluginRoot: dir,
        mainEntry: 'index.mjs',
        grantedCapabilities: []
      })
    )
    await ready
    return { intermediate, markers }
  }

  async function killParentOnceReady(pluginSource: string) {
    const { intermediate, markers } = await startReadyWorker(pluginSource)
    const parentExit = once(intermediate, 'exit')
    intermediate.kill('SIGKILL')
    await parentExit
    await writeFile(markers.parentKilled, '')
    const exitCode = await vi.waitFor(
      async () => {
        const code = await readFile(markers.exit, 'utf8')
        // writeFileSync creates the file before it writes the code, so an empty read is too early.
        if (code === '') {
          throw new Error('exit marker not written yet')
        }
        return code
      },
      { timeout: 5000 }
    )
    return { exitCode, cleanup: await readFile(markers.cleanup, 'utf8').catch(() => null) }
  }

  it('finishes deactivate when a send races the IPC disconnect', async () => {
    const result = await killParentOnceReady(SEND_AFTER_PARENT_DEATH_PLUGIN)

    expect(result).toEqual({ exitCode: '0', cleanup: 'unavailable' })
  })

  it('rejects a host call in flight when the parent dies', async () => {
    const result = await killParentOnceReady(IN_FLIGHT_CALL_PLUGIN)

    expect(result).toEqual({ exitCode: '0', cleanup: 'unavailable' })
  })

  it('exits cleanly on shutdown while the parent remains alive', async () => {
    const { intermediate, markers } = await startReadyWorker(CLEAN_SHUTDOWN_PLUGIN)
    intermediate.send(pluginEvent(WORKER_EVENTS.shutdown))
    const exitCode = await vi.waitFor(
      async () => {
        const code = await readFile(markers.exit, 'utf8')
        if (code === '') {
          throw new Error('exit marker not written yet')
        }
        return code
      },
      { timeout: 5000 }
    )

    expect(exitCode).toBe('0')
    expect(await readFile(markers.cleanup, 'utf8')).toBe('deactivated')
  })

  it.runIf(process.platform === 'win32')(
    'reaps a detached worker whose event loop is blocked after the parent dies',
    async () => {
      const { intermediate, markers } = await startReadyWorker(BLOCKED_EVENT_LOOP_PLUGIN)
      await vi.waitFor(
        async () => {
          const marker = await readFile(markers.blocked, 'utf8')
          if (marker !== '1') {
            throw new Error('blocked marker not written yet')
          }
        },
        { timeout: 5000 }
      )
      const parentExit = once(intermediate, 'exit')
      intermediate.kill('SIGKILL')
      await parentExit
      const pid = workerPid
      expect(pid).toBeTypeOf('number')
      await vi.waitFor(
        () => {
          expect(isProcessAlive(pid!)).toBe(false)
        },
        { timeout: PLUGIN_WORKER_SHUTDOWN_GRACE_MS + 6_000 }
      )
      // Hard-killed by the watchdog while blocked, so JS exit listeners never ran.
      expect(await readFile(markers.exit, 'utf8').catch(() => null)).toBeNull()
    }
  )
})
