import { lstat, readdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import { readProcessCommandLine } from '../daemon/endpoint/identity/daemon-process-inspection'
import { daemonRuntimeDirFor } from '../daemon/endpoint/publication/daemon-runtime-dir'
import { getDaemonSocketPath, getDaemonTokenPath } from '../daemon/launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import { providerRelayOwnershipJournal } from '../daemon/provider-relay/provider-relay-directory'
import { readBootIdentity } from '../agent-hooks/installation/locking/managed-hook-owner-identity'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { AgentSessionProcessIdentity } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRunPlacement } from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import {
  providerGroupAbsent,
  sameProviderProcess
} from '../provider-process/provider-group-orphan-guard'
import { readProviderOwnershipRecord } from '../provider-process/provider-ownership-journal'
import {
  providerOwnerPidAbsent,
  readPosixProcessRow,
  type ProcessRowRead
} from '../provider-process/provider-process-row-read'
import {
  PROCESS_START_TIME_TOLERANCE_MS,
  readProcessStartTimeMs
} from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { providerRelayAgentEndsWithGroup } from './provider-relay-agent-capabilities'
import { providerRelayChannel } from './provider-relay-channel'
import { daemonLaunchArguments } from './provider-relay-daemon-launch-arguments'
import { agentProvenGone } from './provider-relay-exit-probes'

type RelayedPlacement = Extract<AgentSessionRunPlacement, { kind: 'relayed' }>

/**
 * A daemon start that owns its agents' groups does for good; any other answer is asked again, no
 * sooner than this after the scan that gave it ended.
 */
const OWNED_GROUPS_RETRY_MS = 2_000
/** The most journal records one check reads (one per agent a daemon runs); more gives no answer. */
const JOURNAL_RECORDS_READ = 512
/** This boot's id, read once without blocking the app; one that couldn't be read is read again. */
let bootIdRead: Promise<string | undefined> | null = null
/**
 * By exact daemon start: launch nonce, pid and start time. `settledAt`: null while its one scan is
 * still under way, however long that takes.
 */
type OwnedGroups = { owned: Promise<boolean>; settledAt: number | null; proven: boolean }
const ownedGroups = new Map<string, OwnedGroups>()

/**
 * A run its daemon start lists as ended, kept only because the agent's tree close is unproven, is
 * over for a restart once the agent's own process group is proven gone. That needs all of:
 * - the client speaks for the exact daemon start the run recorded (launch nonce, pid, start time);
 * - that start launches each agent as the leader of a process group it owns, so the pid it lists
 *   is the agent itself (a daemon on the compatibility path lists a supervisor, whose exit says
 *   nothing about the agent);
 * - the run's recorded agent process is gone, and so is the group it led.
 * Anything unproven keeps the run. Never on Windows, which has neither journal nor groups, and
 * only on the daemon this build starts its agents under: the proof admits a start on the daemon
 * start that gave it, and on no other.
 */
export async function endedAgentGroupProvenGone(
  asker: Parameters<typeof agentProvenGone>[0],
  client: DaemonClient,
  placement: RelayedPlacement,
  deadlineMs: number
): Promise<boolean> {
  const { daemon, agent } = placement
  // A daemon an older build left running starts no new agents: the next one would start under
  // another daemon start, which this proof says nothing about.
  if (client.protocolVersion !== PROTOCOL_VERSION || !speaksForDaemonStart(client, daemon)) {
    return false
  }
  // The bounded probe queue first; it also takes a token mismatch for an exit, which this doesn't.
  if (!(await agentProvenGone(asker, agent, deadlineMs))) {
    return false
  }
  if (!(await withTimeout(agentAndGroupGone(agent), deadlineMs, false))) {
    return false
  }
  return withTimeout(daemonOwnsAgentGroups(client, daemon), deadlineMs, false)
}

/**
 * The client's hello names exactly this daemon start: launch nonce, pid and start time. A client
 * can lose its daemon or reach another start during any wait, so this is read again, with nothing
 * awaited after, wherever an answer about that start is acted on.
 */
export function speaksForDaemonStart(
  client: DaemonClient | null,
  daemon: RelayedPlacement['daemon']
): boolean {
  const identity = client?.getDaemonIdentity()
  return (
    process.platform !== 'win32' &&
    identity?.launchNonce === daemon.instance &&
    identity.pid === daemon.pid &&
    identity.startedAtMs === daemon.startedAtMs
  )
}

/** The run a start was admitted beside on proof: its relay, and the daemon start that ran it. */
export type ProviderRelayProvenEnd = Pick<RelayedPlacement, 'daemon' | 'relayId'>

/**
 * Nothing else this daemon start lists for the chat can still write to it: it lists no other
 * relay of the chat's, or each one ended, no app holds it, its agent is one that ends with its
 * process group, and no process is left under its agent's pid or in the group that agent led. A
 * pid means that only on a daemon start proven to launch agents as groups it owns; on any other, a
 * listed relay may still write. An earlier start of the chat's whose reply was lost shows here once
 * its daemon registered it, and keeps the chat from starting another while it may run.
 * False means a listed relay may still write. Null means there is no answer for this daemon start.
 */
export async function chatListsNoOtherWriter(
  client: DaemonClient,
  chatKey: string,
  { daemon, relayId }: ProviderRelayProvenEnd,
  deadlineMs: number
): Promise<boolean | null> {
  if (!speaksForDaemonStart(client, daemon)) {
    return null
  }
  const listed = await providerRelayChannel(client)
    .listChats([chatKey], deadlineMs)
    .catch(() => null)
  if (listed?.daemonInstance !== daemon.instance || !speaksForDaemonStart(client, daemon)) {
    return null
  }
  const others = listed.relays.filter(
    (info) => info.chatKey === chatKey && info.relayId !== relayId
  )
  if (others.length === 0) {
    return true
  }
  const owned = await withTimeout(daemonOwnsAgentGroups(client, daemon), deadlineMs, false)
  // The journal scan can outlast the client's hold on this start, and still name the old one.
  if (!speaksForDaemonStart(client, daemon)) {
    return null
  }
  return owned && others.every(relayCanWriteNoMore)
}

function relayCanWriteNoMore(info: ProviderRelayInfo): boolean {
  return (
    info.exit !== null &&
    !info.attached &&
    providerRelayAgentEndsWithGroup(info.agent) &&
    info.pid !== null &&
    providerOwnerPidAbsent(info.pid) &&
    providerGroupAbsent(info.pid)
  )
}

/**
 * No process answers to the agent's pid and none is left in the group it led; or the pid now
 * belongs to a process that started after the agent did, by a start time the run recorded. A pid
 * is handed out again only once no process group carries it (POSIX `fork`), so a reused pid proves
 * the old group empty too. An unrecorded start, an earlier one, or another run's token proves none.
 */
async function agentAndGroupGone(agent: AgentSessionProcessIdentity): Promise<boolean> {
  if (providerOwnerPidAbsent(agent.pid)) {
    return providerGroupAbsent(agent.pid)
  }
  if (agent.processStartTimeMs === null) {
    return false
  }
  const startedAt = await readProcessStartTimeMs(agent.pid).catch(() => null)
  return (
    startedAt !== null && startedAt - agent.processStartTimeMs > PROCESS_START_TIME_TOLERANCE_MS
  )
}

/**
 * Only a daemon that launches agents as groups it owns journals them, and a daemon chooses how it
 * launches once for its whole life: one record it published answers for every agent it started.
 * A daemon can drain its last record, so the answer is kept once seen.
 */
function daemonOwnsAgentGroups(
  client: DaemonClient,
  daemon: RelayedPlacement['daemon']
): Promise<boolean> {
  const key = `${daemon.instance}\0${daemon.pid}\0${daemon.startedAtMs}`
  const now = Date.now()
  const settled = (entry: OwnedGroups): boolean =>
    entry.settledAt !== null && !entry.proven && now - entry.settledAt >= OWNED_GROUPS_RETRY_MS
  const cached = ownedGroups.get(key)
  // A scan under way answers every ask until it ends: a slow one is never started a second time.
  if (cached && !settled(cached)) {
    return cached.owned
  }
  for (const [other, old] of ownedGroups) {
    if (settled(old)) {
      ownedGroups.delete(other)
    }
  }
  const entry: OwnedGroups = {
    owned: journalNamesDaemon(client, daemon).catch(() => false),
    settledAt: null,
    proven: false
  }
  ownedGroups.set(key, entry)
  void entry.owned.then((owned) => {
    entry.proven = owned
    entry.settledAt = Date.now()
  })
  return entry.owned
}

/**
 * Whether this daemon start published a record in its own ownership journal. Read-only, and bound
 * to that start four ways:
 * - runtime folder: the client reaches the daemon by this app's runtime folder's own socket and
 *   token, and only that folder's journal is read (each record names it as its `statePath`);
 * - launcher: the process under the daemon's pid was launched, by its command line read exactly
 *   (`daemonLaunchArguments`), with that socket, that token and the launch nonce the run recorded;
 * - boot and host: the record was written in this boot, on this host;
 * - owner: the record's owner is that pid, alive as the same process that wrote it, and its leader
 *   and watcher have the shape the owned-group launch gives them.
 */
async function journalNamesDaemon(
  client: DaemonClient,
  daemon: RelayedPlacement['daemon']
): Promise<boolean> {
  const runtimeDir = daemonRuntimeDirFor(getAppEnvironment().getPath('userData'))
  const reading = (bootIdRead ??= readBootIdentity())
  const bootId = await reading
  if (!bootId && bootIdRead === reading) {
    bootIdRead = null
  }
  if (
    !bootId ||
    client.socketPath !== getDaemonSocketPath(runtimeDir, client.protocolVersion) ||
    client.tokenPath !== getDaemonTokenPath(runtimeDir, client.protocolVersion)
  ) {
    return false
  }
  const commandLine = await readProcessCommandLine(daemon.pid, process.platform)
  const launched = commandLine ? daemonLaunchArguments(commandLine) : null
  if (
    launched?.socketPath !== client.socketPath ||
    launched.tokenPath !== client.tokenPath ||
    launched.launchNonce !== daemon.instance
  ) {
    return false
  }
  const directory = resolve(providerRelayOwnershipJournal(runtimeDir))
  const folder = await lstat(directory).catch(() => null)
  if (
    !folder?.isDirectory() ||
    (folder.mode & 0o077) !== 0 ||
    (process.getuid && folder.uid !== process.getuid())
  ) {
    return false
  }
  const names = (await readdir(directory).catch(() => [])).filter((name) => name.endsWith('.json'))
  if (names.length > JOURNAL_RECORDS_READ) {
    return false
  }
  const host = hostname()
  // One read of the owner's row per start-time resolution the records use.
  const rows = new Map<string, Promise<ProcessRowRead>>()
  for (const name of names) {
    const record = await readProviderOwnershipRecord(join(directory, name))
    if (
      record?.owner.pid !== daemon.pid ||
      record.statePath !== directory ||
      record.bootId !== bootId ||
      record.hostname !== host ||
      record.leader.pid !== record.pgid ||
      record.leader.pgid !== record.pgid ||
      record.watcher.pgid !== record.watcher.pid
    ) {
      continue
    }
    const resolution = record.owner.startResolution
    const read = rows.get(resolution) ?? readPosixProcessRow(daemon.pid, resolution)
    rows.set(resolution, read)
    const row = await read
    if (row && row !== 'unverifiable' && sameProviderProcess(record.owner, row)) {
      return true
    }
  }
  return false
}
