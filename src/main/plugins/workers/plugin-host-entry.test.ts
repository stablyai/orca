import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginEvent } from '../../../shared/plugins/frames/plugin-protocol'
import {
  PLUGIN_CONNECTION_SHUTDOWN_GRACE_MS,
  PLUGIN_WORKER_SHUTDOWN_GRACE_MS,
  WORKER_EVENTS
} from '../../../shared/plugins/workers/plugin-host-protocol'
import { pluginWorkerLaunchOptions } from './parent-process/plugin-worker-env'

function parentSource(backend: boolean, holdsConnection: boolean): string {
  return `
import { fork } from 'node:child_process'
const options = ${JSON.stringify(pluginWorkerLaunchOptions({}, { electronFork: true, backend, holdsConnection }))}
const child = fork(process.argv[2], [], {
  ...options,
  execArgv: ['--import', 'tsx'],
  serialization: 'advanced',
  env: { ...process.env, ...options.env }
})
child.stdout.resume()
child.stderr.resume()
child.on('message', (message) => process.send({ workerPid: child.pid, event: message.event, payload: message.payload }))
process.on('message', (message) => child.send(message))
`
}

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

const WINDOWS_HIDE_PLUGIN = `
import { spawn, spawnSync, exec, execSync, execFile, execFileSync, fork } from 'node:child_process'
import { tracingChannel } from 'node:diagnostics_channel'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)
const cjsChildProcess = require('child_process')
const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

export default async function activate() {
  const seen = []
  const syncSeen = []
  const channel = tracingChannel('child_process.spawn').start
  const onStart = (message) => {
    seen.push({ file: message.options.file, windowsHide: message.options.windowsHide })
  }
  // spawnSync/execSync/execFileSync emit no child_process.spawn tracing event; NODE_DEBUG logs the normalized options.
  const debugPrefix = \`CHILD_PROCESS \${process.pid}: \`
  const spawnSyncDebugPrefix = \`\${debugPrefix}spawnSync \`
  const originalStderrWrite = process.stderr.write.bind(process.stderr)
  process.stderr.write = (chunk, ...rest) => {
    const text = String(chunk)
    if (text.startsWith(debugPrefix)) {
      if (text.startsWith(spawnSyncDebugPrefix)) {
        const fileMatch = text.match(/^\\s*file:\\s*(['"])(.*?)\\1,?\\s*$/m)
        const hideMatch = text.match(/^\\s*windowsHide:\\s*(true|false)\\b/m)
        syncSeen.push({
          file: fileMatch?.[2],
          windowsHide: hideMatch ? hideMatch[1] === 'true' : undefined
        })
      }
      return true
    }
    return originalStderrWrite(chunk, ...rest)
  }
  channel.subscribe(onStart)
  try {
    const exe = process.execPath
    const okArgs = ['-e', 'process.stdout.write("ok")']
    await new Promise((resolve) => {
      const child = spawn(exe, okArgs, { stdio: 'ignore' })
      child.once('exit', resolve)
    })
    await new Promise((resolve) => exec('echo ok', () => resolve()))
    await new Promise((resolve) => execFile(exe, okArgs, () => resolve()))
    await new Promise((resolve) => cjsChildProcess.execFile(exe, okArgs, () => resolve()))
    const promisedExec = await execAsync('echo ok')
    const promisedExecFile = await execFileAsync(exe, okArgs)
    const forkChild = fork(join(process.env.PLUGIN_DIR, 'child.mjs'), [], {
      execArgv: [],
      stdio: 'ignore'
    })
    await new Promise((resolve) => forkChild.once('exit', resolve))

    const syncSpawnOut = spawnSync(exe, okArgs, { encoding: 'utf8' }).stdout
    const syncExecOut = execSync('echo ok', { encoding: 'utf8' }).trim()
    const syncExecFileOut = execFileSync(exe, okArgs, { encoding: 'utf8' })

    // Use a nonexistent binary so explicit windowsHide: false never spawns a console window.
    const missing = '__nonexistent_orca_windows_hide_probe__'
    await new Promise((resolve) => {
      const child = spawn(missing, [], { windowsHide: false })
      child.once('error', () => resolve())
    })
    await new Promise((resolve) => {
      execFile(missing, [], { windowsHide: false }, () => resolve())
    })
    spawnSync(missing, [], { windowsHide: false })
    try {
      execSync('echo ok', { shell: missing, windowsHide: false })
    } catch {
      // Expected ENOENT for nonexistent shell probe.
    }
    try {
      execFileSync(missing, [], { windowsHide: false })
    } catch {
      // Expected ENOENT for nonexistent binary probe.
    }

    writeFileSync(
      process.env.RESULT_MARKER,
      JSON.stringify({
        seen,
        syncSeen,
        promisedExec: promisedExec.stdout.trim(),
        promisedExecFile: promisedExecFile.stdout,
        syncSpawnOut,
        syncExecOut,
        syncExecFileOut
      })
    )
  } finally {
    process.stderr.write = originalStderrWrite
    channel.unsubscribe(onStart)
  }
}
`

// What a chat app plugin may start; it keeps the chat connected as long as it lives.
const childOf = (then: string) => `
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
export default function activate() {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })
  writeFileSync(process.env.BLOCKED_MARKER, String(child.pid))
  ${then}
}
`

// Its work ends before it can notice that Orca is gone.
const CLOSES_WHILE_ORCA_DIES = `
}
export function deactivate() {
  writeFileSync(process.env.CLEANUP_MARKER, '')
  const deadline = Date.now() + 5000
  while (!existsSync(process.env.PARENT_KILLED) && Date.now() < deadline) {}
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

  async function startReadyWorker(
    pluginSource: string,
    {
      backend = false,
      holdsConnection = false,
      main = 'index.mjs',
      extraEnv = {}
    }: {
      backend?: boolean
      holdsConnection?: boolean
      main?: string
      extraEnv?: NodeJS.ProcessEnv
    } = {}
  ) {
    dir = await mkdtemp(join(tmpdir(), 'orca-plugin-host-entry-'))
    await writeFile(join(dir, main), pluginSource)
    await writeFile(join(dir, 'child.mjs'), 'process.exit(0)\n')
    await writeFile(join(dir, 'parent.mjs'), parentSource(backend, holdsConnection))
    const markers = {
      blocked: join(dir, 'blocked-marker'),
      cleanup: join(dir, 'cleanup-marker'),
      exit: join(dir, 'exit-marker'),
      parentKilled: join(dir, 'parent-killed'),
      result: join(dir, 'result-marker')
    }
    const intermediate = fork(
      join(dir, 'parent.mjs'),
      [resolve('src/main/plugins/workers/plugin-host-entry.ts')],
      {
        env: {
          ...process.env,
          ...extraEnv,
          BLOCKED_MARKER: markers.blocked,
          CLEANUP_MARKER: markers.cleanup,
          EXIT_MARKER: markers.exit,
          PARENT_KILLED: markers.parentKilled,
          RESULT_MARKER: markers.result,
          PLUGIN_DIR: dir
        },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc']
      }
    )
    parent = intermediate
    const started = new Promise<{ event?: string; payload?: { cannotLoad?: true } }>((settle) => {
      intermediate.on('message', (message: { workerPid: number; event?: string }) => {
        workerPid = message.workerPid
        if (message.event === WORKER_EVENTS.ready || message.event === WORKER_EVENTS.fatal) {
          settle(message)
        }
      })
    })
    intermediate.send(
      pluginEvent(WORKER_EVENTS.init, {
        pluginId: 'test.plugin',
        pluginRoot: dir,
        mainEntry: main,
        grantedCapabilities: [],
        ...(holdsConnection
          ? { holdsConnection, shutdownGraceMs: PLUGIN_CONNECTION_SHUTDOWN_GRACE_MS }
          : {})
      })
    )
    return { intermediate, markers, first: await started }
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

  it.each(process.platform === 'win32' ? ['main', 'backend'] : ['backend'])(
    'reaps a blocked worker after its %s parent dies',
    async (owner) => {
      const { intermediate, markers } = await startReadyWorker(BLOCKED_EVENT_LOOP_PLUGIN, {
        backend: owner === 'backend'
      })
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

  it.runIf(process.platform === 'win32')(
    'defaults windowsHide for static ESM, CJS, and promisified child_process calls while preserving explicit false',
    async () => {
      const { markers } = await startReadyWorker(WINDOWS_HIDE_PLUGIN, {
        extraEnv: { NODE_DEBUG: 'child_process' }
      })
      const raw = await vi.waitFor(
        async () => {
          const text = await readFile(markers.result, 'utf8')
          if (text === '') {
            throw new Error('result marker not written yet')
          }
          return text
        },
        { timeout: 10_000 }
      )
      const parsed: {
        seen: { file: string; windowsHide: boolean | undefined }[]
        syncSeen: { file: string | undefined; windowsHide: boolean | undefined }[]
        promisedExec: string
        promisedExecFile: string
        syncSpawnOut: string
        syncExecOut: string
        syncExecFileOut: string
      } = JSON.parse(raw)
      const missing = '__nonexistent_orca_windows_hide_probe__'
      const defaulted = parsed.seen.filter((entry) => entry.file !== missing)
      const explicitFalse = parsed.seen.filter((entry) => entry.file === missing)
      const syncDefaulted = parsed.syncSeen.filter((entry) => entry.file !== missing)
      const syncExplicitFalse = parsed.syncSeen.filter((entry) => entry.file === missing)

      expect(defaulted).toHaveLength(7)
      expect(defaulted.every((entry) => entry.windowsHide === true)).toBe(true)
      expect(explicitFalse).toHaveLength(2)
      expect(explicitFalse.every((entry) => entry.windowsHide === false)).toBe(true)
      expect(syncDefaulted).toHaveLength(3)
      expect(syncDefaulted.every((entry) => entry.windowsHide === true)).toBe(true)
      expect(syncExplicitFalse).toHaveLength(3)
      expect(syncExplicitFalse.every((entry) => entry.windowsHide === false)).toBe(true)
      expect(parsed.promisedExec).toBe('ok')
      expect(parsed.promisedExecFile).toBe('ok')
      expect(parsed.syncSpawnOut).toBe('ok')
      expect(parsed.syncExecOut).toBe('ok')
      expect(parsed.syncExecFileOut).toBe('ok')
    }
  )

  // Else the old connection stays beside the next one, and each message comes twice.
  it.runIf(process.platform !== 'win32').each([
    ['a stuck', 'setTimeout(() => { for (;;) {} })'],
    ['a healthy', ''],
    ['a closing', CLOSES_WHILE_ORCA_DIES]
  ])('ends %s chat app plugin and its children after Orca died', async (_name, then) => {
    const { intermediate, markers } = await startReadyWorker(childOf(then), {
      holdsConnection: true
    })
    const child = Number(await readFile(markers.blocked, 'utf8'))
    try {
      expect(isProcessAlive(child)).toBe(true)
      if (then === CLOSES_WHILE_ORCA_DIES) {
        intermediate.send(pluginEvent(WORKER_EVENTS.shutdown))
        await vi.waitFor(() => readFile(markers.cleanup))
      }
      const parentExit = once(intermediate, 'exit')
      intermediate.kill('SIGKILL')
      await parentExit
      await writeFile(markers.parentKilled, '')
      await vi.waitFor(() => expect([workerPid!, child].filter(isProcessAlive)).toEqual([]), {
        timeout: PLUGIN_WORKER_SHUTDOWN_GRACE_MS + 6_000
      })
    } finally {
      if (isProcessAlive(child)) {
        process.kill(child, 'SIGKILL')
      }
    }
  })

  // Else one bad moment of the disk takes the chat app offline until somebody notices.
  it.each([
    ['code that cannot be read', 'export default function (', true],
    ['no function to start', 'export const name = 1', true],
    ['a file that is not there now', "import './later'", false],
    ['a saved state that is cut off', `JSON.parse('{"a":')`, false]
  ])('says whether another try can help after %s', async (_name, source, cannotLoad) => {
    const { first } = await startReadyWorker(source, { holdsConnection: true, main: 'index.ts' })
    expect(first.event).toBe(WORKER_EVENTS.fatal)
    expect(first.payload?.cannotLoad ?? false).toBe(cannotLoad)
  })
})
