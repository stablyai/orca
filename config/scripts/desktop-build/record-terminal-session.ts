// Run by Bun: one real session in the terminal daemon, so the start-order list holds what terminals use.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { DaemonClient } from '../../../src/main/daemon/transport/client/daemon-client'

const ANSWER_TIMEOUT_MS = 15_000
const SHELLS = ['first', 'second', 'third']
const PLAIN_OUTPUT = 'seq 1 20000; echo plain-"end"'
const COLOUR_OUTPUT = `i=0; while [ $i -lt 400 ]; do printf '\\033[1;3%dmrow %d\\033[0m caf\\303\\251\\n' $((i % 8)) $i; i=$((i + 1)); done; echo colour-"end"`
const FULL_SCREEN = `printf '\\033[?1049h\\033[2J\\033[5;10Hbox\\033[7mfull\\033[0m'; sleep 0.2; printf '\\033[?1049l'; echo screen-"end"`

const [, , program, home, orderPath] = process.argv
if (!program || !home || !orderPath) {
  throw new Error('Usage: record-terminal-session.ts <program> <empty folder> <order file>')
}
const terminalHost = process.env.ORCA_TERMINAL_HOST_BIN
if (!terminalHost) {
  throw new Error('ORCA_TERMINAL_HOST_BIN must name a built orca-terminal-host')
}
mkdirSync(home, { recursive: true })
const socketPath = join(home, 's')
const tokenPath = join(home, 't')
writeFileSync(tokenPath, 'order-record-token', { mode: 0o600 })

// Nothing from the caller's environment: a shell or systemd scope of its own would change the recording.
const daemon = spawn(
  program,
  ['--orca-internal-child', 'daemon-entry', '--socket', socketPath, '--token', tokenPath],
  {
    cwd: home,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      PATH: process.env.PATH,
      HOME: home,
      LANG: 'C.UTF-8',
      ORCA_USER_DATA_PATH: home,
      ORCA_TERMINAL_HOST_BIN: terminalHost,
      BUN_OPTIONS: '--smol',
      BUN_AOT_ORDER_OUT: orderPath
    }
  }
)
let stderr = ''
daemon.stderr.on('data', (chunk) => (stderr += String(chunk)))
const exited = once(daemon, 'exit')
// The build stops a slow recording with SIGTERM, which skips `finally`.
process.once('SIGTERM', () => {
  daemon.kill('SIGTERM')
  void Promise.race([exited, delay(5_000)]).then(() => {
    daemon.kill('SIGKILL')
    process.exit(1)
  })
})

const output = new Map<string, string>()

async function until(what: string, isDone: () => boolean): Promise<void> {
  const deadline = Date.now() + ANSWER_TIMEOUT_MS
  while (!isDone()) {
    if (Date.now() > deadline || daemon.exitCode !== null) {
      throw new Error(`The recorded terminal never showed ${what}: ${stderr.slice(-2000)}`)
    }
    await delay(20)
  }
}

async function connect(): Promise<DaemonClient> {
  const client = new DaemonClient({ socketPath, tokenPath })
  client.onEvent((raw) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the client parsed it as a daemon event.
    const event = raw as { sessionId?: string; payload?: { data?: unknown } }
    if (event.sessionId && typeof event.payload?.data === 'string') {
      output.set(event.sessionId, (output.get(event.sessionId) ?? '') + event.payload.data)
    }
  })
  const deadline = Date.now() + ANSWER_TIMEOUT_MS
  for (;;) {
    try {
      await client.ensureConnected()
      return client
    } catch (error) {
      if (Date.now() > deadline || daemon.exitCode !== null) {
        throw new Error(`The recorded daemon did not answer: ${stderr.slice(-2000)}`, {
          cause: error
        })
      }
      await delay(50)
    }
  }
}

const attach = (client: DaemonClient, sessionId: string): Promise<unknown> =>
  client.request('createOrAttach', {
    sessionId,
    cols: 120,
    rows: 30,
    cwd: home,
    env: {},
    shellOverride: '/bin/sh'
  })

async function type(client: DaemonClient, sessionId: string, data: string, shows: string) {
  output.set(sessionId, '')
  client.notify('write', { sessionId, data })
  await until(shows, () => output.get(sessionId)?.includes(shows) === true)
}

async function recordSession(): Promise<void> {
  const client = await connect()
  for (const sessionId of SHELLS) {
    await attach(client, sessionId)
    // Any prompt: a login profile may replace PS1.
    await until('a prompt', () => Boolean(output.get(sessionId)))
  }
  for (const key of 'echo') {
    await type(client, 'first', key, key)
  }
  await type(client, 'first', ' typed-"end"\r', 'typed-end')
  await type(client, 'first', `${PLAIN_OUTPUT}\r`, 'plain-end')
  await type(client, 'second', `${COLOUR_OUTPUT}\r`, 'colour-end')
  client.notify('resize', { sessionId: 'second', cols: 90, rows: 24 })
  await type(client, 'second', `${FULL_SCREEN}\r`, 'screen-end')
  await client.request('getSnapshot', { sessionId: 'second' })
  client.disconnect()

  const restarted = await connect()
  for (const sessionId of SHELLS) {
    await attach(restarted, sessionId)
  }
  await type(restarted, 'third', 'echo again-"end"\r', 'again-end')
  await restarted.request('listSessions', undefined)
  for (const sessionId of SHELLS) {
    await restarted.request('kill', { sessionId })
  }
  restarted.disconnect()
}

try {
  await recordSession()
  daemon.kill('SIGTERM')
  const [code, signal] = await Promise.race([exited, delay(ANSWER_TIMEOUT_MS, ['timeout', null])])
  if (code !== 0) {
    throw new Error(`The recorded daemon did not stop (${signal ?? code}): ${stderr.slice(-2000)}`)
  }
} finally {
  if (daemon.exitCode === null && daemon.signalCode === null) {
    daemon.kill('SIGKILL')
  }
}
process.exit(0)
