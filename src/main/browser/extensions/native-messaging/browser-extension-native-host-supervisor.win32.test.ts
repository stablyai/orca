import { execFileSync } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getForkedChildEntryPath } from '../../../worker-threads/forked-child-entry-path'
import {
  killAllNativeHosts,
  startNativeHost,
  type NativeHostConnection
} from './browser-extension-native-host-process'

vi.mock('../../../worker-threads/forked-child-entry-path', () => ({
  getForkedChildEntryPath: vi.fn()
}))

const ROOT = resolve(__dirname, '../../../../..')
const HOST_SOURCE = `
const { spawn } = require('node:child_process')
let pending = Buffer.alloc(0)
const send = (value) => {
  const body = Buffer.from(JSON.stringify(value))
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length)
  process.stdout.write(Buffer.concat([head, body]))
}
const handle = (message) => {
  if (message.type === 'describe') {
    send({ args: process.argv.slice(2), cwd: process.cwd(), env: process.env, pid: process.pid })
  } else if (message.type === 'detach') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    child.once('spawn', () => send({ pid: child.pid }))
  } else if (message.type === 'exit') {
    process.stdout.write('', () => process.exit(7))
  } else {
    send(message)
  }
}
process.stdin.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk])
  while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32LE(0)) {
    const end = 4 + pending.readUInt32LE(0)
    handle(JSON.parse(pending.subarray(4, end).toString('utf8')))
    pending = pending.subarray(end)
  }
})
`

type HostReply = { pid: number; env: NodeJS.ProcessEnv; args?: string[]; cwd?: string }

let dir: string
let runtimePath: string
let supervisorEntry: string
const connections: NativeHostConnection[] = []

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function openHost(args: string[] = []) {
  const messages: HostReply[] = []
  const programs: string[] = []
  let child: ChildProcessWithoutNullStreams | undefined
  let closed: string | null = null
  const connection = await startNativeHost(
    { name: 'com.example.host', program: process.execPath, args: [join(dir, 'host.cjs'), ...args] },
    {
      onMessage: (json) => messages.push(JSON.parse(json)),
      onClose: (error) => {
        closed = error
      }
    },
    (spec) => {
      programs.push(spec.program)
      child = spawnProcess(spec)
      return child
    }
  )
  connections.push(connection)
  const request = async (message: object) => {
    const count = messages.length
    connection.send(JSON.stringify(message))
    await vi.waitFor(() => expect(messages.length).toBe(count + 1), { timeout: 10_000 })
    return messages[count]
  }
  return { connection, request, programs, supervisor: () => child, closed: () => closed }
}

describe.skipIf(process.platform !== 'win32')('native host supervisor', () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca native host '))
    await writeFile(join(dir, 'host.cjs'), HOST_SOURCE)
    const bun = join(ROOT, 'node_modules/bun/bin/bun.exe')
    execFileSync(
      process.execPath,
      [
        join(ROOT, 'config/scripts/desktop-build/build-desktop-bun-aot-runtime.mjs'),
        '--out-dir',
        dir
      ],
      { cwd: ROOT, env: { ...process.env, ORCAD_BUN_EXECUTABLE: bun }, stdio: 'inherit' }
    )
    runtimePath = join(dir, 'orca-runtime.exe')
    expect(existsSync(runtimePath)).toBe(true)
    supervisorEntry = join(dir, 'supervisor.cjs')
    execFileSync(
      bun,
      [
        'build',
        join(__dirname, 'browser-extension-native-host-supervisor-entry.ts'),
        '--target=node',
        '--format=cjs',
        '--external=node-pty',
        `--outfile=${supervisorEntry}`
      ],
      { cwd: ROOT, stdio: 'inherit' }
    )
  }, 300_000)

  beforeEach(() => {
    vi.mocked(getForkedChildEntryPath).mockReturnValue(supervisorEntry)
    vi.stubEnv('ORCA_APP_RESOURCES_PATH', ROOT)
    vi.stubEnv('BUN_OPTIONS', undefined)
    vi.stubEnv('BUN_BE_BUN', undefined)
    vi.stubEnv('ELECTRON_RUN_AS_NODE', undefined)
  })

  afterEach(() => {
    for (const connection of connections.splice(0)) {
      connection.close()
    }
    killAllNativeHosts()
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })

  for (const kind of ['bun-aot', 'node'] as const) {
    describe(kind, () => {
      const useKind = () => {
        vi.stubEnv('ORCA_DESKTOP_BUN_AOT_RUNTIME', kind === 'bun-aot' ? runtimePath : undefined)
        return kind === 'bun-aot' ? runtimePath : process.execPath
      }

      it('gives the host exactly Orca’s environment, arguments and binary stdio', async () => {
        const program = useKind()
        vi.stubEnv('BUN_BE_BUN', 'user-value')
        const args = ['chrome-extension://abc/', '--parent-window=0', 'a "quoted\\" é value']
        const host = await openHost(args)
        expect(host.programs).toEqual([program])
        const { env, ...rest } = await host.request({ type: 'describe' })
        const byUpperName = (env: NodeJS.ProcessEnv) =>
          Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]))
        expect(rest).toMatchObject({ args, cwd: resolve(process.execPath, '..') })
        expect(byUpperName(env)).toEqual(byUpperName(process.env))
        const large = { text: '\r\n\u001a\u0000é😀'.repeat(40_000) }
        expect(await host.request(large)).toEqual(large)
      })

      it('reports the host’s exit and passes on its exit code', async () => {
        useKind()
        const host = await openHost()
        const supervisor = host.supervisor()
        host.connection.send(JSON.stringify({ type: 'exit' }))
        await vi.waitFor(() => expect(host.closed()).toMatch(/exited/i), { timeout: 10_000 })
        await vi.waitFor(() => expect(supervisor?.exitCode).toBe(7), { timeout: 10_000 })
      })

      it.each(['kill', 'disconnect'] as const)(
        'ends the host and its detached descendants on %s',
        async (how) => {
          useKind()
          const host = await openHost()
          const { pid: hostPid } = await host.request({ type: 'describe' })
          const { pid: detachedPid } = await host.request({ type: 'detach' })
          expect([isAlive(hostPid), isAlive(detachedPid)]).toEqual([true, true])
          if (how === 'kill') {
            killAllNativeHosts()
          } else {
            host.supervisor()?.disconnect()
          }
          await vi.waitFor(
            () => expect([isAlive(hostPid), isAlive(detachedPid)]).toEqual([false, false]),
            { timeout: 10_000 }
          )
        }
      )

      it('refuses a host that cannot start without trying another supervisor', async () => {
        useKind()
        const text = join(dir, 'not-a-program.exe')
        await writeFile(text, 'text')
        let spawns = 0
        await expect(
          startNativeHost(
            { name: 'com.example.broken', program: text, args: [] },
            { onMessage: () => {}, onClose: () => {} },
            (spec) => {
              spawns += 1
              return spawnProcess(spec)
            }
          )
        ).rejects.toThrow('Failed to start native messaging host.')
        expect(spawns).toBe(1)
      })
    })
  }

  it('falls back to the packaged supervisor when the Bun runtime cannot run', async () => {
    const broken = join(dir, 'broken-runtime.exe')
    await writeFile(broken, (await readFile(runtimePath)).subarray(0, 4096))
    vi.stubEnv('ORCA_DESKTOP_BUN_AOT_RUNTIME', broken)
    const host = await openHost()
    expect(host.programs).toEqual([broken, process.execPath])
    expect(await host.request({ echo: 1 })).toEqual({ echo: 1 })
  })
})
