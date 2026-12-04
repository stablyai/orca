import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { jsonProperty } from '../../../shared/json-stream/json-value-property'
import { openDirectory } from '../../../shared/open-directory'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import { providerRelayRoute } from '../../provider-relay/provider-relay-route'
import {
  ACP_KEPT_TEMP_OWNER_FILE,
  acpKeptTempFolderActive,
  acpSharedRelayChatKeyForAttempt,
  keptTempExitObserved,
  listAcpSpawnFences,
  parseAcpKeptTempOwner,
  removeKeptAcpFolder,
  validAcpSpawnFenceWatermark,
  type AcpKeptTempOwner
} from './acp-kept-temp-folders'

const SWEEP_BATCH_LIMIT = 64
const PROBE_WAIT_MS = 3_000

type Evidence = {
  listClients?: () => Promise<DaemonClient[]>
  listInstance?: (client: DaemonClient) => Promise<ProviderRelayListResult | null>
}

function matches(client: DaemonClient, daemon: AcpKeptTempOwner['daemon']): boolean {
  const identity = client.getDaemonIdentity()
  return (
    identity?.launchNonce === daemon.instance &&
    identity.pid === daemon.pid &&
    identity.startedAtMs === daemon.startedAtMs
  )
}

function exitUnproven(relay: ProviderRelayInfo): boolean {
  return relay.exit === null || relay.treeCloseUnproven === true
}

async function closeRelayOnStart(
  client: DaemonClient,
  daemon: AcpKeptTempOwner['daemon'],
  relayId: string,
  waitMs = PROBE_WAIT_MS
): Promise<boolean> {
  const reply = await withTimeout(
    providerRelayChannel(client)
      .close(relayId)
      .catch(() => null),
    waitMs,
    null
  )
  return matches(client, daemon) && jsonProperty(reply, 'closed') === true
}

function validFenceReply(
  info: ProviderRelayListResult | null,
  client: DaemonClient,
  daemon: AcpKeptTempOwner['daemon']
): info is ProviderRelayListResult & { spawnFencedThroughMs: number } {
  return (
    info?.daemonInstance === daemon.instance &&
    validAcpSpawnFenceWatermark(info.spawnFencedThroughMs) &&
    matches(client, daemon)
  )
}

async function verifyRelayIdExited(
  client: DaemonClient,
  daemon: AcpKeptTempOwner['daemon'],
  relayId: string,
  options: {
    requestClose?: boolean
    list?: (client: DaemonClient) => Promise<ProviderRelayListResult | null>
  } = {}
): Promise<boolean> {
  const info = await withTimeout(
    (options.list
      ? options.list(client)
      : listAcpSpawnFences(client, PROBE_WAIT_MS, [relayId])
    ).catch(() => null),
    PROBE_WAIT_MS,
    null
  )
  if (!validFenceReply(info, client, daemon)) {
    return false
  }
  const relay = info.relays.find((entry) => entry.relayId === relayId)
  if (!relay || !exitUnproven(relay)) {
    return true
  }
  return !options.requestClose && Boolean(relay.exit) && !relay.attached
    ? closeRelayOnStart(client, daemon, relay.relayId)
    : false
}

/** Exact-target exit proof for one attempt without listing the entire daemon. */
export async function proveKeptAcpAttemptExited(
  owner: AcpKeptTempOwner,
  options: {
    requestClose?: boolean
    closeWaitMs?: number
    listClients?: () => Promise<DaemonClient[]>
    onDiscovered?: (relayId: string, pid: number) => Promise<void> | void
  } = {}
): Promise<boolean> {
  const { daemon, relayId, spawnDeadlineAtMs } = owner
  const closeWaitMs = options.closeWaitMs ?? PROBE_WAIT_MS
  const all = await withTimeout(
    options.listClients?.() ?? providerRelayRoute()?.all() ?? Promise.resolve([]),
    PROBE_WAIT_MS,
    []
  )
  const client = all.find((candidate) => matches(candidate, daemon))
  if (!client) {
    return false
  }
  if (relayId) {
    if (options.requestClose && (await closeRelayOnStart(client, daemon, relayId, closeWaitMs))) {
      return true
    }
    return verifyRelayIdExited(client, daemon, relayId, { requestClose: options.requestClose })
  }
  const chatKey = acpSharedRelayChatKeyForAttempt(owner.agent, owner.attemptId)
  const info = await withTimeout(
    listAcpSpawnFences(client, PROBE_WAIT_MS, { chatKeys: [chatKey] }).catch(() => null),
    PROBE_WAIT_MS,
    null
  )
  if (!validFenceReply(info, client, daemon) || info.listsChats !== true) {
    return false
  }
  const outstanding = info.relays.filter(
    (entry) => entry.chatKey === chatKey && exitUnproven(entry)
  )
  if (outstanding.length === 0) {
    return spawnDeadlineAtMs !== undefined && info.spawnFencedThroughMs >= spawnDeadlineAtMs
  }
  const relay = outstanding[0]
  if (
    outstanding.length !== 1 ||
    !relay ||
    relay.attached ||
    (!options.requestClose && relay.exit === null)
  ) {
    return false
  }
  if (relay.pid !== null) {
    await Promise.resolve(options.onDiscovered?.(relay.relayId, relay.pid)).catch(() => undefined)
  }
  return closeRelayOnStart(client, daemon, relay.relayId, closeWaitMs)
}

function readExitEvidence(deps: Evidence) {
  const list = deps.listInstance ?? ((client) => listAcpSpawnFences(client, PROBE_WAIT_MS))
  let clients: Promise<Map<string, DaemonClient>> | undefined
  const listings = new Map<
    string,
    Promise<
      | {
          through: number
          outstanding: Map<string, ProviderRelayInfo[]>
          outstandingByRelay: Map<string, ProviderRelayInfo>
        }
      | false
    >
  >()
  return async (owner: AcpKeptTempOwner): Promise<boolean> => {
    const { daemon, spawnDeadlineAtMs } = owner
    clients ??= withTimeout(
      deps.listClients?.() ?? providerRelayRoute()?.all() ?? Promise.resolve([]),
      PROBE_WAIT_MS,
      []
    ).then(
      (all) =>
        new Map(
          all.flatMap((client) => {
            const identity = client.getDaemonIdentity()
            return identity ? [[identity.launchNonce, client] as const] : []
          })
        )
    )
    const client = (await clients).get(daemon.instance)
    if (client && matches(client, daemon)) {
      let listing = listings.get(daemon.instance)
      if (!listing) {
        listing = withTimeout(list(client), PROBE_WAIT_MS, null).then((info) => {
          if (!validFenceReply(info, client, daemon)) {
            return false
          }
          const outstanding = new Map<string, ProviderRelayInfo[]>()
          const outstandingByRelay = new Map<string, ProviderRelayInfo>()
          for (const relay of info.relays) {
            if (!exitUnproven(relay)) {
              continue
            }
            outstandingByRelay.set(relay.relayId, relay)
            const matches = outstanding.get(relay.chatKey)
            if (matches) {
              matches.push(relay)
            } else {
              outstanding.set(relay.chatKey, [relay])
            }
          }
          return { through: info.spawnFencedThroughMs, outstanding, outstandingByRelay }
        })
        listings.set(daemon.instance, listing)
      }
      const inventory = await listing
      if (inventory && matches(client, daemon)) {
        if (owner.relayId !== undefined) {
          const relay = inventory.outstandingByRelay.get(owner.relayId)
          if (!relay) {
            // Only trust absence from the cached sweep listing once it covers the spawn fence;
            // otherwise re-probe after reading the owner file so a newly spawned relay stays safe.
            return spawnDeadlineAtMs !== undefined && inventory.through >= spawnDeadlineAtMs
              ? true
              : verifyRelayIdExited(client, daemon, owner.relayId, { list: deps.listInstance })
          }
          if (!relay.exit || relay.attached) {
            return false
          }
          return closeRelayOnStart(client, daemon, relay.relayId)
        }
        if (spawnDeadlineAtMs === undefined || inventory.through < spawnDeadlineAtMs) {
          return false
        }
        const chatKey = acpSharedRelayChatKeyForAttempt(owner.agent, owner.attemptId)
        const relays = inventory.outstanding.get(chatKey) ?? []
        if (relays.length === 0) {
          return true
        }
        // A detached live relay can still be entering its first attach. The daemon caps that wait.
        const relay = relays[0]
        if (relays.length !== 1 || !relay?.exit || relay.attached) {
          return false
        }
        return closeRelayOnStart(client, daemon, relay.relayId)
      }
    }
    // The stored process identifies the root. It cannot prove the descendants died with it.
    return false
  }
}

/** Each yield finishes a bounded batch. Resume the same pass to advance past unknown owners. */
export async function* sweepAcpKeptTempRoot(
  root: string,
  deps: Evidence & { logger?: StructuredAgentSessionLogger } = {}
): AsyncGenerator<{ scanned: number; removed: number; preserved: number }> {
  const directory = await openDirectory(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return null
  })
  if (!directory) {
    return
  }
  const proven = readExitEvidence(deps)
  const sweepBatch = async (paths: string[]) => {
    let removed = 0
    let active = 0
    for (let i = 0; i < paths.length; i += 8) {
      await Promise.all(
        paths.slice(i, i + 8).map(async (path) => {
          if (acpKeptTempFolderActive(path)) {
            active += 1
            return
          }
          const raw = await readFile(join(path, ACP_KEPT_TEMP_OWNER_FILE), 'utf8').catch(() => '')
          const owner = parseAcpKeptTempOwner(raw)
          if (owner && (await proven(owner)) && (await removeKeptAcpFolder(path, deps.logger))) {
            keptTempExitObserved(path)
            removed += 1
          }
        })
      )
    }
    return { scanned: paths.length, removed, preserved: paths.length - removed - active }
  }

  let paths: string[] = []
  for await (const entry of directory) {
    if (entry.isDirectory() && entry.name.startsWith('run-')) {
      paths.push(join(root, entry.name))
      if (paths.length === SWEEP_BATCH_LIMIT) {
        yield await sweepBatch(paths)
        paths = []
      }
    }
  }
  if (paths.length > 0) {
    yield await sweepBatch(paths)
  }
}
