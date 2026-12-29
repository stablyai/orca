import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { botHostGeneration, onBotHostCameBack } from '@/lib/bot-host-link-read'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { onOwnerMessagesChanged } from './owner-messages-changed-window-event'
import {
  readOwnerMessageHosts,
  subscribeOwnerMessageHosts,
  type OwnerMessageHost
} from './owner-message-hosts'

/** What a host's owner list answers; `omitted` is absent from hosts that list everything. */
export type OwnerMessageList = { messages: OwnerMessage[]; omitted?: number }

export type OwnerMessageHostRead = {
  host: OwnerMessageHost
  value: OwnerMessageList | null
  failed: boolean
  reading: boolean
  again: boolean
  /** A clear settled during the read: its answer may still hold the cleared message. */
  stale: boolean
  stopNotices: () => void
}

export type OwnerMessageHostReads = {
  reads: ReadonlyMap<ExecutionHostId, OwnerMessageHostRead>
  start: () => void
  stop: () => void
  readAll: () => void
  /** Reads one host again; a read of it still out is dropped for this one. */
  readOne: (hostId: ExecutionHostId) => void
  /** Drops cleared messages from the host's last answer. */
  applyClear: (hostId: ExecutionHostId, ids: ReadonlySet<string>) => void
}

/**
 * One read at a time per host; asks during it join one more after it. A read sent before the host's event
 * stream came back is dropped and the host read again. A failed read waits for a notice, a focus or a retry.
 */
export function createOwnerMessageHostReads(options: {
  onChange: () => void
}): OwnerMessageHostReads {
  const reads = new Map<ExecutionHostId, OwnerMessageHostRead>()
  let stopHosts: (() => void) | null = null

  function readHost(read: OwnerMessageHostRead): void {
    if (read.reading) {
      read.again = true
      return
    }
    read.reading = true
    read.again = false
    read.stale = false
    const hostId = read.host.hostId
    const generation = botHostGeneration(hostId)
    const live = (): boolean => reads.get(hostId) === read
    let taken = false
    void callRuntimeRpc<OwnerMessageList>(read.host.target, 'ownerMessages.owner.list', undefined, {
      background: true
    })
      .then((value) => {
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
        if (!outdated && (!read.again || taken)) {
          options.onChange()
        }
        if (read.again || outdated) {
          readHost(read)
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
    },
    applyClear: (hostId, ids) => {
      const read = reads.get(hostId)
      if (read?.value) {
        read.value = {
          ...read.value,
          messages: read.value.messages.filter((message) => !ids.has(message.id))
        }
      }
    }
  }
}
