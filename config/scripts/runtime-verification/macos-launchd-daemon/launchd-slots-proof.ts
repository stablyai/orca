// Updates in a row with chats open, each in its own process as a real update is. Every service that
// still holds a chat must keep its launchd slot, its agent and its address until that chat closes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { macDaemonJobLabel } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-job-label'
import { listLocalTerminalDaemonTargets } from '../../../../src/main/daemon/launch/local-terminal-daemon-stop'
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
import { check, isAlive, run } from './macos-process-inspection'
import { appPath, profile, report, resourcesPath, selectRuntime } from './launchd-proof-app'

/** Every address taken, then one more update that has to keep the running service. */
const FULL = CHATS_ASIDE_ADDRESS_COUNT + 1
const KEPT = { idleStopMs: null, markers: [] }
const AGENT = `console.log('agent-ready')
require('node:readline').createInterface({ input: process.stdin })
  .on('line', (line) => console.log('answer:' + line)).on('close', () => process.exit(0))
setTimeout(() => process.exit(3), 30 * 60_000)
`

type Saved = { shell: string; services: { pid: number; chat: string }[] }

const relayClients = (): DaemonClient[] => daemonState.getProviderRelayHostClients()
const currentPid = (): number => daemonState.getCurrentDaemonPid() ?? 0

/** Read from launchd itself: slot by service pid. */
function runningSlots(): Map<number, string> {
  const label = macDaemonJobLabel(profile.userData)
  return new Map(
    run('/bin/launchctl', ['list'])
      .split('\n')
      .map((row) => row.split('\t'))
      .filter(([pid, , name]) => pid !== '-' && (name === label || name?.startsWith(`${label}.`)))
      .map(([pid, , name]) => [Number(pid), name.slice(label.length + 1) || 'plain'])
  )
}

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
  const question = `${chat}-${profile.version}`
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

async function proveServices(saved: Saved, expectedSlots: string[]): Promise<void> {
  const pids = saved.services.map(({ pid }) => pid)
  await waitFor(() => runningSlots().size === pids.length, `${pids.length} launchd jobs run`)
  const slots = runningSlots()
  const actual = pids.map((pid) => slots.get(pid) ?? 'none')
  check(actual.join() === expectedSlots.join(), `the services hold the slots ${actual.join(', ')}`)
  const targets = await listLocalTerminalDaemonTargets(profile.userData)
  check(targets.length === pids.length, 'uninstall can account for every service')
  for (const { chat } of saved.services) {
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
  saved.services = [...parked, { pid: currentPid(), chat: '' }]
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
  const pid = currentPid()
  check(getLastMacDaemonForkReason() === null, 'the service did not fall back to a fork')
  await proveShell(saved)

  const standbys = ['primary-ho', 'primary-ho2', 'primary-ho3', 'primary-ho4']
  if (update <= FULL) {
    check(pid !== before, `update ${update} runs its own service`)
    const chat = `chat-${update}`
    await startChat(chat)
    saved.services.push({ pid, chat })
    await proveServices(saved, ['plain', ...standbys].slice(0, update))
  } else if (update === FULL + 1) {
    check(pid === before, 'with every address taken, the running service stays')
    await proveServices(saved, ['plain', ...standbys])
    const [oldest] = saved.services.splice(0, 1)
    await closeChat(oldest.chat)
    await waitFor(() => !isAlive(oldest.pid), 'a parked service ends with its last chat')
    await proveServices(saved, standbys)
  } else {
    check(pid !== before, 'the freed address and slot let the next update run its own service')
    saved.services.push({ pid, chat: '' })
    await proveServices(saved, [...standbys, 'plain'])
    await proveRestart(saved)
    await proveServices(saved, [...standbys, 'plain'])
    for (const { chat } of saved.services.filter((service) => service.chat)) {
      await closeChat(chat)
    }
    await daemonState
      .getProviderRelayHostClient()
      ?.request('shutdown', { killSessions: true })
      .catch(() => {})
    await waitFor(() => runningSlots().size === 0, 'no service is left')
  }
  writeFileSync(file, JSON.stringify(saved))
  report.slots = { update, services: saved.services, slots: [...runningSlots()] }
  await daemonState.disconnectDaemon()
}
