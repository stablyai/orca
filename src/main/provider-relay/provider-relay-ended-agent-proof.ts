import { lstat, readdir } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { readProcessCommandLine } from '../daemon/endpoint/identity/daemon-process-inspection'
import { daemonRuntimeDirFor } from '../daemon/endpoint/publication/daemon-runtime-dir'
import { getDaemonSocketPath, getDaemonTokenPath } from '../daemon/launch/daemon-spawner'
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
import { providerRelayChannel } from './provider-relay-channel'
import { daemonLaunchArguments } from './provider-relay-daemon-launch-arguments'
import { agentProvenGone } from './provider-relay-exit-probes'

type RelayedPlacement = Extract<AgentSessionRunPlacement, { kind: 'relayed' }>

/** A daemon start that owns its agents' groups does for good; any other answer is asked again. */
const OWNED_GROUPS_RETRY_MS = 2_000
/** The most journal records one check reads (one per agent a daemon runs); more gives no answer. */
const JOURNAL_RECORDS_READ = 512
/** This boot's id, read once without blocking the app; one that couldn't be read is read again. */
let bootIdRead: Promise<string | undefined> | null = null
/** By exact daemon start: launch nonce, pid and start time. */
const ownedGroups = new Map<string, { at: number; owned: Promise<boolean>; proven: boolean }>()

/**
 * A run its daemon start lists as ended, kept only because the agent's tree close is unproven, is
 * over for a restart once the agent's own process group is proven gone. That needs all of:
 * - the client speaks for the exact daemon start the run recorded (launch nonce, pid, start time);
 * - that start launches each agent as the leader of a process group it owns, so the pid it lists
 *   is the agent itself (a daemon on the compatibility path lists a supervisor, whose exit says
 *   nothing about the agent);
 * - the run's recorded agent process is gone, and so is the group it led.
 * Anything unproven keeps the run. Never on Windows, which has neither journal nor groups.
 */
export async function endedAgentGroupProvenGone(
  asker: Parameters<typeof agentProvenGone>[0],
  client: DaemonClient,
  placement: RelayedPlacement,
  deadlineMs: number
): Promise<boolean> {
  const { daemon, agent } = placement
  const identity = client.getDaemonIdentity()
  if (
    process.platform === 'win32' ||
    identity?.launchNonce !== daemon.instance ||
    identity.pid !== daemon.pid ||
    identity.startedAtMs !== daemon.startedAtMs
  ) {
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
 * Nothing else this daemon start lists for the chat can still write to it: every other relay of
 * the chat's ended, no app holds it, and no process is left under its agent's pid or in the group
 * that agent led. An earlier start of the chat's whose reply was lost shows here once its daemon
 * registered it, and keeps the chat from starting another while it may run. An unanswered listing
 * proves nothing.
 */
export async function chatListsNoOtherWriter(
  client: DaemonClient,
  chatKey: string,
  placement: RelayedPlacement,
  deadlineMs: number
): Promise<boolean> {
  if (process.platform === 'win32') {
    return false
  }
  const listed = await providerRelayChannel(client)
    .listChats([chatKey], deadlineMs)
    .catch(() => null)
  if (
    !listed ||
    (listed.daemonInstance !== undefined && listed.daemonInstance !== placement.daemon.instance)
  ) {
    return false
  }
  return listed.relays.every(
    (info) =>
      info.chatKey !== chatKey ||
      info.relayId === placement.relayId ||
      (info.exit !== null &&
        !info.attached &&
        info.pid !== null &&
        providerOwnerPidAbsent(info.pid) &&
        providerGroupAbsent(info.pid))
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
  const cached = ownedGroups.get(key)
  if (cached && (cached.proven || now - cached.at < OWNED_GROUPS_RETRY_MS)) {
    return cached.owned
  }
  for (const [other, old] of ownedGroups) {
    if (!old.proven && now - old.at >= OWNED_GROUPS_RETRY_MS) {
      ownedGroups.delete(other)
    }
  }
  const entry = {
    at: now,
    owned: journalNamesDaemon(client, daemon).catch(() => false),
    proven: false
  }
  ownedGroups.set(key, entry)
  void entry.owned.then((owned) => {
    entry.proven = owned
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
