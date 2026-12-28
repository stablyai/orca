// One read of every message host: one read at a time per host, asks during it joined into one more after it,
// re-read on the host's message notices. A read sent before the host's event stream came back (the bot
// catalog's coming-back of the host) says nothing of it now, so its answer is dropped and the host is read
// again. A host whose read failed is tried again after a while; its last answer, if any, stays.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
import { onOwnerMessagesChanged } from '@/lib/owner-messages-changed-window-event'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import {
  readOwnerMessageHosts,
  subscribeOwnerMessageHosts,
  type OwnerMessageHost
} from './owner-message-hosts'

/** How long a read that failed waits before trying again. */
const RETRY_AFTER_MS = 10_000

/** What a host's owner list answers. */
export type OwnerMessageList = { messages: OwnerMessage[] }

export type OwnerMessageHostRead = {
  host: OwnerMessageHost
  value: OwnerMessageList | null
  /** Whether the latest read failed. Before any answer has landed, nothing is known of this host. */
  failed: boolean
  reading: boolean
  again: boolean
  /** A clear settled during the read: its answer may still hold the cleared message. */
  stale: boolean
  retryTimer: ReturnType<typeof setTimeout> | undefined
  stopNotices: () => void
}

export type OwnerMessageHostReads = {
  reads: ReadonlyMap<ExecutionHostId, OwnerMessageHostRead>
  /** Follows the hosts: a host that joins is read, one that leaves takes its value. */
  start: () => void
  stop: () => void
  readAll: () => void
  /** Reads one host again; a read of it still out is dropped for this one. */
  readOne: (hostId: ExecutionHostId) => void
}

export function createOwnerMessageHostReads(options: {
  /** Told whenever what the reads hold, or which hosts they hold, changes. */
  onChange: () => void
}): OwnerMessageHostReads {
  const reads = new Map<ExecutionHostId, OwnerMessageHostRead>()
  let stopHosts: (() => void) | null = null

  function readHost(read: OwnerMessageHostRead): void {
    clearTimeout(read.retryTimer)
    if (read.reading) {
      read.again = true
      return
    }
    read.reading = true
    read.again = false
    read.stale = false
    const hostId = read.host.hostId
    const generation = botHostGeneration(hostId)
    // A host gone from the list, or reads stopped meanwhile, take nothing from a late answer.
    const live = (): boolean => reads.get(hostId) === read
    let taken = false
    void callRuntimeRpc<OwnerMessageList>(read.host.target, 'ownerMessages.owner.list', undefined, {
      background: true
    })
      .then((value) => {
        // A notice during the read only asks for another; the answer is still good.
        if (live() && generation === botHostGeneration(hostId) && !read.stale) {
          taken = true
          read.value = value
          read.failed = false
        }
      })
      .catch((error: unknown) => {
        if (live()) {
          console.warn(`Failed to read agent messages on ${hostId}:`, error)
          read.failed = true
        }
      })
      .finally(() => {
        read.reading = false
        if (!live()) {
          return
        }
        const outdated = generation !== botHostGeneration(hostId)
        // With a read queued, a failure waits for the queued read to settle.
        if (!outdated && (!read.again || taken)) {
          options.onChange()
        }
        if (read.again || outdated) {
          readHost(read)
        } else if (read.failed) {
          read.retryTimer = setTimeout(() => readHost(read), RETRY_AFTER_MS)
        }
      })
  }

  function follow(): void {
    const hosts = readOwnerMessageHosts()
    const listed = new Set(hosts.map((host) => host.hostId))
    for (const [hostId, read] of reads) {
      if (!listed.has(hostId)) {
        read.stopNotices()
        reads.delete(hostId)
      }
    }
    for (const host of hosts) {
      const held = reads.get(host.hostId)
      if (held) {
        held.host = host
        continue
      }
      const read: OwnerMessageHostRead = {
        host,
        value: null,
        failed: false,
        reading: false,
        again: false,
        stale: false,
        retryTimer: undefined,
        stopNotices: () => {}
      }
      reads.set(host.hostId, read)
      const stopChanges = onOwnerMessagesChanged(() => readHost(read), host.hostId)
      const stopCameBack = onBotHostCameBack((cameBackId) => {
        if (cameBackId === host.hostId) {
          readHost(read)
        }
      })
      read.stopNotices = () => {
        stopChanges()
        stopCameBack()
        clearTimeout(read.retryTimer)
      }
      readHost(read)
    }
    options.onChange()
  }

  return {
    reads,
    start: () => {
      stopHosts = subscribeOwnerMessageHosts(follow)
      follow()
    },
    stop: () => {
      stopHosts?.()
      stopHosts = null
      reads.forEach((read) => read.stopNotices())
      reads.clear()
    },
    readAll: () => reads.forEach(readHost),
    readOne: (hostId) => {
      const read = reads.get(hostId)
      if (read) {
        read.stale = read.reading
        readHost(read)
      }
    }
  }
}
