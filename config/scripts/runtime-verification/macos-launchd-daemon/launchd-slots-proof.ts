// Updates in a row with chats open, each in its own process as a real update is. Every service that
// still holds a chat must keep its launchd slot, its agent and its address until that chat closes.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { macDaemonJobLabel } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-job-label'
import {
  listLocalTerminalDaemonTargets,
  stopLocalTerminalDaemons,
  UnverifiedTerminalDaemonError
} from '../../../../src/main/daemon/launch/local-terminal-daemon-stop'
import { CHATS_ASIDE_ADDRESS_COUNT } from '../../../../src/main/daemon/protocol/daemon-protocol-version'
import type {
  ProviderRelayListResult,
  ProviderRelaySpawnResult
} from '../../../../src/main/daemon/protocol/daemon-provider-relay-protocol'
import { initDaemonPtyProvider } from '../../../../src/main/daemon/providers/lifecycle/daemon-provider-init'
import { restartDaemon } from '../../../../src/main/daemon/providers/lifecycle/daemon-provider-restart'
import * as daemonState from '../../../../src/main/daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonClient } from '../../../../src/main/daemon/transport/client/daemon-client'
import { Session } from './launchd-daemon-session'
import { check, commandLine, isAlive, run } from './macos-process-inspection'
import { appPath, profile, report, resourcesPath, selectRuntime } from './launchd-proof-app'

/** Every address taken, then one more update that has to keep the running service. */
const FULL = CHATS_ASIDE_ADDRESS_COUNT + 1
const TAKEOVER = FULL + 3
const LAST_UPDATE = TAKEOVER + 1
const KEPT = { idleStopMs: null, markers: [] }
const AGENT = `console.log('agent-ready')
require('node:readline').createInterface({ input: process.stdin })
  .on('line', (line) => console.log('answer:' + line)).on('close', () => process.exit(0))
setTimeout(() => process.exit(3), 30 * 60_000)
`

type Service = { pid: number; chat: string; slot: string }
type Saved = { shell: string; services: Service[] }

const relayClients = (): DaemonClient[] => daemonState.getProviderRelayHostClients()
const currentPid = (): number => daemonState.getCurrentDaemonPid() ?? 0

/** Read from launchd itself: slot and pid of each job, null for one that no longer runs. */
function launchdJobs(): [slot: string, pid: number | null][] {
  const label = macDaemonJobLabel(profile.userData)
  return run('/bin/launchctl', ['list'])
    .split('\n')
    .map((row) => row.split('\t'))
    .filter(([, , name]) => name === label || name?.startsWith(`${label}.`))
    .map(([pid, , name]) => [
      name.slice(label.length + 1) || 'plain',
      pid === '-' ? null : Number(pid)
    ])
}

const slotOf = (pid: number): string =>
  launchdJobs().find(([, running]) => running === pid)?.[0] ?? 'none'

const currentService = (chat = ''): Service => ({
  pid: currentPid(),
  chat,
  slot: slotOf(currentPid())
})

async function waitFor(condition: () => boolean, message: string): Promise<void> {
  for (let i = 0; i < 150 && !condition(); i++) {
    await delay(100)
  }
  check(condition(), message)
}

async function findChat(chat: string): Promise<{ client: DaemonClient; relayId: string }> {
  for (const client of relayClients()) {
    // A service that just closed its last chat may be gone; a missing chat fails below.
    const listed = await client
      .ensureConnectedWithin(5_000)
      .then(() => client.request<ProviderRelayListResult>('relayList', {}))
      .catch(() => null)
    const relay = listed?.relays.find((entry) => entry.chatKey === chat && entry.exit === null)
    if (relay) {
      return { client, relayId: relay.relayId }
    }
  }
  throw new Error(`No service the app knows holds ${chat}`)
}

async function startChat(chat: string): Promise<void> {
  const script = join(profile.userData, 'agent.cjs')
  writeFileSync(script, AGENT)
  const client = daemonState.getProviderRelayHostClient()
  check(client, 'the running service hosts chats')
  const started = await client.request<ProviderRelaySpawnResult>('relaySpawn', {
    chatKey: chat,
    agent: 'claude',
    policy: KEPT,
    spec: {
      command: process.execPath,
      args: [script],
      cwd: profile.userData,
      env: { PATH: '/usr/bin:/bin', HOME: profile.userData },
      ownerExecutable: join(appPath, 'Contents', 'MacOS', 'orca-provider-exec'),
      appVersion: profile.version,
      entryPath: join(resourcesPath, 'app.asar.unpacked', 'out', 'main', 'daemon-entry.js')
    }
  })
  check('pid' in started, `${chat} starts in the running service (${JSON.stringify(started)})`)
}

async function proveChatAnswers(chat: string): Promise<void> {
  const { client, relayId } = await findChat(chat)
  // Attaching replays earlier answers, so each question must be new.
  const question = `${chat}-${randomUUID()}`
  let output = ''
  const stopListening = client.onEvent((event) => (output += JSON.stringify(event)))
  await client.request('relayAttach', { relayId, fromSeq: 1, policy: KEPT })
  await client.request('relayWrite', { relayId, data: `${question}\n` })
  await waitFor(() => output.includes(`answer:${question}`), `${chat} still answers`)
  stopListening()
  await client.request('relayDetach', { relayId, policy: KEPT })
}

/** A parked service may end, and its connection with it, before it answers its last close. */
async function closeChat(chat: string): Promise<void> {
  const { client, relayId } = await findChat(chat)
  await client.request('relayClose', { relayId, grace: 'brief' }).catch(() => {})
}

async function proveShell(saved: Saved): Promise<void> {
  const handle = daemonState.getDaemonSpawner()?.getHandle()
  check(handle, 'the app has a terminal service')
  const session = new Session(handle)
  await session.client.ensureConnected()
  await session.openShell('kept')
  const shell = await session.shell('kept', 'echo $$')
  check(Number(shell) > 1, 'the first terminal answers')
  if (saved.shell) {
    check(shell === saved.shell, 'it is still the same shell')
  }
  saved.shell = shell
  session.client.disconnect()
}

/** It can't verify a parked service younger than ten seconds. A parked one is listed by address and by job. */
async function listUninstallTargets(): Promise<string[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await listLocalTerminalDaemonTargets(profile.userData)
    } catch (error) {
      if (attempt === 15 || !(error instanceof UnverifiedTerminalDaemonError)) {
        throw error
      }
      await delay(1_000)
    }
  }
}

async function proveServices({ services }: Saved): Promise<void> {
  const running = () => launchdJobs().filter(([, pid]) => pid !== null)
  await waitFor(
    () => running().length === services.length,
    `${services.length} launchd jobs run: ${services.map(({ slot }) => slot).join(', ')}`
  )
  check(
    services.every(({ pid, slot }) => slot !== 'none' && slotOf(pid) === slot),
    'every service kept its slot'
  )
  const found = (await listUninstallTargets()).map((target): unknown => JSON.parse(target)[2])
  check(
    new Set(found).size === services.length && services.every(({ pid }) => found.includes(pid)),
    'uninstall finds exactly these services'
  )
  for (const { chat } of services) {
    if (chat) {
      await proveChatAnswers(chat)
    }
  }
}

async function proveRestart(saved: Saved): Promise<void> {
  const parked = saved.services.filter(({ chat }) => chat)
  const stopped = currentPid()
  const asked = await restartDaemon({})
  check(asked.status === 'confirmation-required', `Restart asks first (${asked.status})`)
  check(!asked.retired?.length, 'Restart does not count services with chats among those it ends')
  const { adopted, adoptedRelay } = asked
  const done = await restartDaemon({ confirmedDaemon: adopted, confirmedRelay: adoptedRelay })
  check(done.status === 'restarted', `the confirmed Restart finishes (${done.status})`)
  await waitFor(() => !isAlive(stopped), 'Restart ends the running service')
  check(
    parked.every(({ pid }) => isAlive(pid)),
    'services with chats survive Restart'
  )
  check(getLastMacDaemonForkReason() === null, 'the restarted service did not fall back to a fork')
  // Its terminals end with it, as the confirmation says.
  saved.shell = ''
  saved.services = [...parked, currentService()]
  await proveServices(saved)
  await proveShell(saved)
}

async function proveUninstall(saved: Saved): Promise<void> {
  await daemonState.disconnectDaemon()
  const targets = await listUninstallTargets()
  await stopLocalTerminalDaemons(profile.userData, targets)
  check(
    saved.services.every(({ pid }) => !isAlive(pid)),
    'uninstall stops every service'
  )
  check(launchdJobs().length === 0, 'uninstall leaves no launchd job')
}

async function endOldestParked(saved: Saved): Promise<void> {
  const [oldest] = saved.services.splice(0, 1)
  await closeChat(oldest.chat)
  await waitFor(() => !isAlive(oldest.pid), 'a parked service ends with its last chat')
  await proveServices(saved)
}

async function proveNewService(saved: Saved, update: number): Promise<void> {
  const previous = saved.services.at(-1)
  if (update === TAKEOVER) {
    // Nothing to park, and no address for it: the successor starts beside it and takes its terminals.
    check(previous && !previous.chat, 'the service to replace holds no chat')
    await waitFor(() => !isAlive(previous.pid), 'the replaced service ends')
    saved.services.pop()
    check(commandLine(currentPid()).includes('.ho-'), 'its successor started on temporary paths')
  }
  const service = currentService()
  check(
    service.slot !== previous?.slot && saved.services.every(({ slot }) => slot !== service.slot),
    `it runs in a slot of its own (${service.slot})`
  )
  saved.services.push(service)
  const slots = saved.services.map(({ slot }) => slot).join()
  if (update === 3) {
    check(slots === 'plain,primary-ho,primary-ho2', `Restart starts from the slots ${slots}`)
    await proveRestart(saved)
  }
  if (update === FULL + 2) {
    check(service.slot === 'plain', 'the freed slot is used again')
    await proveServices(saved)
    await proveRestart(saved)
  } else if (update !== LAST_UPDATE) {
    const chat = `chat-${update}`
    await startChat(chat)
    Object.assign(saved.services.at(-1) ?? {}, { chat })
  }
  await proveServices(saved)
  if (update === TAKEOVER) {
    await endOldestParked(saved)
  }
}

/** One app start of the version `update` stands for, then its quit. */
export async function proveSlots(update: number): Promise<void> {
  profile.userData = process.env.ORCA_PROOF_SLOTS_PROFILE ?? ''
  profile.version = `1.0.${update}`
  mkdirSync(profile.userData, { recursive: true, mode: 0o700 })
  selectRuntime('node')
  const file = join(profile.userData, 'slots-proof.json')
  const saved: Saved = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { shell: '', services: [] }
  const before = saved.services.at(-1)?.pid
  await initDaemonPtyProvider(undefined, { macosLoginSessionWatch: true })
  check(getLastMacDaemonForkReason() === null, 'the service did not fall back to a fork')
  await proveShell(saved)

  if (update === FULL + 1) {
    check(currentPid() === before, 'with every address taken, the running service stays')
    await proveServices(saved)
    await endOldestParked(saved)
  } else {
    check(currentPid() !== before, `update ${update} runs its own service`)
    await proveNewService(saved, update)
  }
  report.slots = { update, services: saved.services }
  if (update === LAST_UPDATE) {
    await proveUninstall(saved)
    return
  }
  writeFileSync(file, JSON.stringify(saved))
  await daemonState.disconnectDaemon()
}
