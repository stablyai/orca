// A service that hosts a chat, and where to find it once it gave its address to a successor.
import { homedir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../../src/main/daemon/launch/daemon-spawner'
import { readDaemonPidRecord as readPidFile } from '../../../../src/main/daemon/endpoint/identity/daemon-endpoint-incarnation'
import { PROTOCOL_VERSION } from '../../../../src/main/daemon/protocol/daemon-protocol-version'
import { DaemonClient } from '../../../../src/main/daemon/transport/client/daemon-client'
import { Session } from './launchd-daemon-session'
import { appPath, profile } from './launchd-proof-app'
import { isAlive, run } from './macos-process-inspection'

export type ChatHost = { service: number; pid: number; relayId?: string }
type Slot = { ms: number; slot: string; staged: boolean; bun: boolean }
const lab: { labSlotLook?: () => void; labSlots?: Slot[] } = globalThis as never
/** Every process below a service, so an ended terminal shows. */
export function below(pid: number): number[] {
  const all = run('/bin/ps', ['axww', '-o', 'pid=,ppid='])
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
  const found = [pid]
  for (const p of found) {
    found.push(...all.filter(([, parent]) => parent === p).map(([child]) => child!))
  }
  return found.slice(1)
}
/** One chat of `cat`, read once, because a chat nobody ever read ends after a minute. */
export async function startChat(): Promise<ChatHost> {
  const session = new Session({} as never)
  await session.client.ensureConnected()
  const ownerExecutable = run('/usr/bin/find', [
    appPath,
    '-name',
    'orca-provider-exec',
    '-type',
    'f'
  ]).split('\n')[0]!
  const env = { PATH: '/usr/bin:/bin' }
  const spec = { command: '/bin/cat', args: [], cwd: homedir(), env, ownerExecutable }
  const made = await session.client.request<{ relayId?: string; pid?: number }>('relaySpawn', {
    spec,
    chatKey: 'lab',
    agent: 'lab'
  })
  const read = await session.client.request('relayAttach', { relayId: made.relayId, fromSeq: 0 })
  const host = { service: session.pid, pid: made.pid ?? 0, relayId: made.relayId }
  session.client.disconnect()
  console.log(`HANG ${JSON.stringify(['chat', { made, read, ...host }])}`)
  return host
}
const until = async (done: () => boolean, ms: number) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end;) {
    await delay(5)
  }
  return done()
}
/** The current service, without terminals or an app, ends by itself; only then does a start launch a new one. */
export async function waitForCurrentToEnd(): Promise<{ pid: number; ended: boolean }> {
  const pid = readPidFile(getDaemonPidPath(getDaemonRuntimeDir()))?.pid ?? 0
  return { pid, ended: await until(() => !pid || !isAlive(pid), 20_000) }
}
/** Ends the chat just before the next launch looks at the normal slot, at that look, or 30 ms after it. */
export async function endChatAround(
  { service, relayId }: ChatHost,
  when: string
): Promise<() => Promise<Record<string, unknown>>> {
  const dir = getDaemonRuntimeDir()
  const lower = PROTOCOL_VERSION - 1
  const client = new DaemonClient({
    socketPath: getDaemonSocketPath(dir, lower),
    tokenPath: getDaemonTokenPath(dir, lower),
    protocolVersion: lower
  })
  await client.ensureConnectedWithin(5000)
  let askedAt = 0
  let closedAt = 0
  let goneAt = 0
  let lookedAt = 0
  let answer: unknown = null
  const close = () => {
    askedAt = Date.now()
    void client
      .request('relayClose', { relayId, grace: 'brief' })
      .catch((error: unknown) => String(error).slice(0, 200))
      .then((reply) => {
        answer = reply
        closedAt = Date.now()
        client.disconnect()
      })
    void until(() => !isAlive(service), 60_000).then(() => (goneAt = Date.now()))
  }
  lab.labSlots = []
  lab.labSlotLook = () => {
    if (lookedAt) {
      return
    }
    lookedAt = Date.now()
    if (when === 'look') {
      close()
    } else if (when === 'after') {
      setTimeout(close, 30)
    }
  }
  if (when === 'before') {
    close()
  }
  return async () => {
    const gone = await until(() => goneAt > 0 && !isAlive(service), 20_000)
    const since = (at: number) => (at && lookedAt ? at - lookedAt : null)
    return {
      when,
      gone,
      answer,
      looked: lookedAt > 0,
      askedMs: since(askedAt),
      closedMs: since(closedAt),
      goneMs: since(goneAt),
      slots: lab.labSlots
    }
  }
}
/** Whether the service with the chat lives at the address one version down, and the current one is another. */
export async function lookAside({ service, pid }: ChatHost): Promise<Record<string, unknown>> {
  const dir = getDaemonRuntimeDir()
  const lower = PROTOCOL_VERSION - 1
  const client = new DaemonClient({
    socketPath: getDaemonSocketPath(dir, lower),
    tokenPath: getDaemonTokenPath(dir, lower),
    protocolVersion: lower
  })
  let helloPid = 0
  let helloError: string | null = null
  try {
    await client.ensureConnectedWithin(5000)
    helloPid = client.getDaemonIdentity()?.pid ?? 0
  } catch (error) {
    helloError = String(error).slice(0, 200)
  }
  client.disconnect()
  return {
    service,
    serviceAlive: isAlive(service),
    chat: pid,
    chatAlive: isAlive(pid) && below(service).includes(pid),
    record: readPidFile(getDaemonPidPath(dir, lower))?.pid ?? 0,
    helloPid,
    helloError,
    current: readPidFile(getDaemonPidPath(dir))?.pid ?? 0,
    jobs: run('/bin/launchctl', ['list'])
      .split('\n')
      .filter((l) => l.includes('com.stablyai.orca.terminal')),
    hosts: run('/bin/ps', ['axww', '-o', 'pid=,ppid=,args='])
      .split('\n')
      .filter((l) => l.includes('orca-terminal-host') && l.includes(profile.userData))
      .map((l) => l.slice(0, 300))
  }
}
