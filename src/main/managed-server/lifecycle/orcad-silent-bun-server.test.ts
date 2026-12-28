// Which silence may stop a Bun server: only silence on the port that server itself published.
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { FakeOrcadHost } from '../activation/orcad-activation-host-test-harness'
import {
  emptyOrcadActivationRecord,
  withActivatedVersion
} from '../activation/orcad-activation-record'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import type * as PreflightModule from '../install/orcad-remote-preflight'
import type * as InstallLockModule from '../install/remote-install-lock'
import { leaveSilentBunServer } from './orcad-managed-serving'

const BUN = '0.2.0+bb01bb01bb01'
const NODE = '0.2.0+cc01cc01cc01'
const PID = 9999
const PREFERRED_PORT = 6768
const PUBLISHED_PORT = 6801

const remote = vi.hoisted(
  (): { host: FakeOrcadHost | null; answering: number[]; readiness: string | undefined } => ({
    host: null,
    answering: [],
    readiness: ''
  })
)

/** Runs the host's own check for real, against files, ports and a clock that only exist here. */
function runHostCheck(script: string): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>()
  let now = 0
  let said = ''
  let exited = false
  const files: Record<string, string | undefined> = {
    'pid-file': `${PID}\n`,
    'readiness-file': remote.readiness,
    [`/proc/${PID}/stat`]: `${PID} (orcad) S ${Array(18).fill('0').join(' ')} 0`,
    '/proc/uptime': '1000 0'
  }
  const get = ({ port }: { port: number }, onAnswer: () => void) => ({
    on: (event: string, listener: () => void) => {
      if (event === 'error' && !exited) {
        queueMicrotask(remote.answering.includes(port) ? onAnswer : listener)
      }
    }
  })
  runInNewContext(script, {
    URL,
    require: (name: string) =>
      name === 'node:http'
        ? { get }
        : {
            readFileSync: (path: string) => {
              if (files[path] === undefined) {
                throw new Error(`ENOENT: ${path}`)
              }
              return files[path]
            }
          },
    process: {
      argv: ['node', 'pid-file', 'readiness-file'],
      exit: () => {
        exited = true
        resolve(said)
      }
    },
    console: { log: (word: string) => (said ||= word) },
    Date: { now: () => now },
    setTimeout: (task: () => void, delayMs: number) => {
      now += delayMs
      queueMicrotask(task)
    }
  })
  return promise
}

vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => ({
  ...(await original<typeof ExecCommandModule>()),
  execCommand: async (_conn: unknown, command: string) => {
    const check = /"\$orcad_runtime" -e '(const http = [\s\S]+? ask\(\);)' '/u.exec(command)?.[1]
    if (check) {
      return runHostCheck(check.replaceAll(`'\\''`, `'`))
    }
    const write = /printf %s '([\s\S]+)' > '[^']+' && \{ .+ mv -f '[^']+' '([^']+)'; \}$/u.exec(
      command
    )
    if (write?.[1] && write[2]) {
      remote.host?.write(write[2], write[1])
      return ''
    }
    return remote.host?.exec(command)
  }
}))
vi.mock('../install/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    remote.host?.acquireFence(args[3])
  }
}))
vi.mock('../install/orcad-remote-preflight', async (original) => ({
  ...(await original<typeof PreflightModule>()),
  preflightInstalledOrcad: async () => ({})
}))

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const host = new FakeOrcadHost()
  host.record = JSON.stringify(
    withActivatedVersion(emptyOrcadActivationRecord(), BUN, null, new Date(0))
  )
  host.alive.add(BUN)
  host.pidFiles.add(BUN)
  host.runtimeFallback = JSON.stringify({
    schemaVersion: 1,
    pairs: [{ bun: BUN, node: NODE, bunRuntime: '1.5.0' }],
    crashes: [],
    failed: null
  })
  remote.host = host
  remote.readiness = `starting\n${JSON.stringify({
    type: 'orca_server_ready',
    boundEndpoint: `ws://127.0.0.1:${PUBLISHED_PORT}`,
    health: { pid: PID }
  })}\n`
})
afterEach(() => vi.restoreAllMocks())

function leaveServerAskedForAtPreferredPort(): Promise<boolean> {
  const target = { id: 'box', label: 'box', host: 'box', port: 22, username: 'u' }
  return leaveSilentBunServer(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host answers every command.
      conn: { getConnectGeneration: () => 1, getTarget: () => target } as OrcadHostTransport,
      host: getRemoteHostPlatform('linux-x64'),
      remoteHome: '/home/u',
      userDataDir: '/home/u/.orca',
      nodePath: '',
      bindHost: '127.0.0.1',
      port: PREFERRED_PORT
    },
    'box'
  )
}

it('keeps a healthy Bun server that serves another port than the preferred one', async () => {
  remote.answering = [PUBLISHED_PORT]
  expect(await leaveServerAskedForAtPreferredPort()).toBe(false)
  expect(remote.host?.alive.has(BUN)).toBe(true)
  expect(remote.host?.activeVersion()).toBe(BUN)
})

it('moves to the Node server when the Bun server is silent, whoever answers the preferred port', async () => {
  remote.answering = [PREFERRED_PORT]
  expect(await leaveServerAskedForAtPreferredPort()).toBe(true)
  expect(remote.host?.alive.has(BUN)).toBe(false)
  expect(remote.host?.activeVersion()).toBe(NODE)
})

it.each([undefined, ''])('keeps a Bun server whose port file is missing or empty', async (file) => {
  remote.readiness = file
  expect(await leaveServerAskedForAtPreferredPort()).toBe(false)
  expect(remote.host?.alive.has(BUN)).toBe(true)
  expect(console.warn).not.toHaveBeenCalled()
})
