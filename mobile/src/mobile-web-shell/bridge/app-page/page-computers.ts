import { createBridgeRpcClient } from '../bridge-rpc-client'
import type { BridgeRpcClient } from '../client-state/bridge-rpc-client-contract'
import {
  createOrcaBridgePageTransport,
  type OrcaBridgePageChannel
} from '../page-lifecycle/orca-bridge-page-channel'
import {
  createPageDeviceStore,
  publishComputerDeviceStores,
  type PageDeviceStore
} from '../page-storage/page-device-store'
import {
  BRIDGE_APP_PAGE_GRANT,
  BRIDGE_APP_VERB,
  NO_APP_FACTS,
  appActResultSchema,
  type BridgeAppAction,
  type BridgeAppActResult,
  type BridgeAppFacts
} from './bridge-app-page'
import { computerTagBytes, readComputerFrame, tagComputerFrame } from './computer-frames'
import { createComputerRows } from './computer-rows'

type OpenComputer = { client: BridgeRpcClient; store: PageDeviceStore; holders: number }

/** An app page's reach: the app's facts, and one bridge client per computer a screen is using. */
export type PageComputers = {
  readonly facts: () => BridgeAppFacts
  readonly onFacts: (listener: (facts: BridgeAppFacts) => void) => () => void
  /** Opens that computer's bridge, or keeps it open for one more holder. */
  readonly hold: (hostId: string) => void
  readonly release: (hostId: string) => void
  /** Null until its bridge has answered: a client's getters throw before then. */
  readonly clientOf: (hostId: string) => BridgeRpcClient | null
  readonly storeOf: (hostId: string) => PageDeviceStore | null
  /** Waits for that computer's bridge, if a screen holds one; null when none does or it never answers. */
  readonly openStore: (hostId: string) => Promise<PageDeviceStore | null>
  /** Fires when a computer's client comes, goes or first becomes readable. */
  readonly onClients: (listener: (hostId: string) => void) => () => void
  readonly act: (action: BridgeAppAction, signal?: AbortSignal) => Promise<BridgeAppActResult>
}

// Between two screens nobody holds a computer; closing its bridge then would drop and re-read every list.
const RELEASE_LINGER_MS = 10_000

// A computer whose bridge never answers must not hold a restore open.
const STORE_WAIT_MS = 2_000

export type ComputerChannels = {
  /** The document's own frames, on the one channel the shell injects. */
  readonly own: OrcaBridgePageChannel
  readonly port: (hostId: string) => OrcaBridgePageChannel
  readonly close: (hostId: string) => void
}

/** Splits the page's one channel into the document's own frames and one port per computer. */
export function splitComputerChannels(channel: OrcaBridgePageChannel): ComputerChannels {
  const ports = new Map<string, OrcaBridgePageChannel>()
  const own: OrcaBridgePageChannel = {
    postMessage: (json) => channel.postMessage(json),
    onmessage: null
  }
  channel.onmessage = (event) => {
    const tagged = readComputerFrame(event.data)
    if (tagged === null) {
      own.onmessage?.(event)
    } else if (tagged !== 'malformed') {
      ports.get(tagged.hostId)?.onmessage?.({ data: tagged.frame })
    }
  }
  return {
    own,
    port: (hostId) => {
      const port: OrcaBridgePageChannel = {
        postMessage: (json) => channel.postMessage(tagComputerFrame(hostId, json)),
        onmessage: null
      }
      ports.set(hostId, port)
      return port
    },
    close: (hostId) => {
      ports.delete(hostId)
    }
  }
}

let published: PageComputers | null = null

/** Null on a page that belongs to one computer. */
export function readPageComputers(): PageComputers | null {
  return published
}

export function publishPageComputers(
  own: BridgeRpcClient,
  channels: ComputerChannels
): PageComputers | null {
  if (own.getShellSession()?.grants.native.includes(BRIDGE_APP_PAGE_GRANT) !== true) {
    return null
  }
  const open = new Map<string, OpenComputer>()
  const closing = new Map<string, ReturnType<typeof setTimeout>>()
  const clientListeners = new Set<(hostId: string) => void>()
  const moved = (hostId: string): void => clientListeners.forEach((listener) => listener(hostId))
  const readable = (entry: OpenComputer | undefined): OpenComputer | null =>
    entry !== undefined && entry.client.getShellSession() !== null ? entry : null

  function close(hostId: string): void {
    const entry = open.get(hostId)
    if (entry === undefined || entry.holders > 0) {
      return
    }
    open.delete(hostId)
    entry.client.close()
    channels.close(hostId)
    moved(hostId)
  }

  published = {
    facts: () => own.getShellSession()?.app ?? NO_APP_FACTS,
    onFacts: own.onAppFactsUpdate,
    hold: (hostId) => {
      clearTimeout(closing.get(hostId))
      closing.delete(hostId)
      const held = open.get(hostId)
      if (held !== undefined) {
        held.holders += 1
        return
      }
      const client = createBridgeRpcClient({
        ...createOrcaBridgePageTransport(channels.port(hostId)),
        hostId,
        frameOverheadBytes: computerTagBytes(hostId)
      })
      open.set(hostId, { client, store: createPageDeviceStore(client), holders: 1 })
      client.onReady(() => moved(hostId))
    },
    release: (hostId) => {
      const held = open.get(hostId)
      if (held === undefined) {
        return
      }
      held.holders = Math.max(0, held.holders - 1)
      if (held.holders === 0) {
        clearTimeout(closing.get(hostId))
        closing.set(
          hostId,
          setTimeout(() => {
            closing.delete(hostId)
            close(hostId)
          }, RELEASE_LINGER_MS)
        )
      }
    },
    clientOf: (hostId) => readable(open.get(hostId))?.client ?? null,
    storeOf: (hostId) => readable(open.get(hostId))?.store ?? null,
    openStore: (hostId) => {
      const ready = readable(open.get(hostId))
      if (ready !== null) {
        return Promise.resolve(ready.store)
      }
      if (!open.has(hostId)) {
        return Promise.resolve(null)
      }
      return new Promise((resolve) => {
        const settle = (): void => {
          clearTimeout(timer)
          clientListeners.delete(listener)
          resolve(readable(open.get(hostId))?.store ?? null)
        }
        const listener = (moved: string): void => {
          if (moved === hostId) {
            settle()
          }
        }
        const timer = setTimeout(settle, STORE_WAIT_MS)
        clientListeners.add(listener)
      })
    },
    onClients: (listener) => {
      clientListeners.add(listener)
      return () => {
        clientListeners.delete(listener)
      }
    },
    act: async (action, signal) =>
      appActResultSchema.parse((await own.callNativeVerb(BRIDGE_APP_VERB, action, signal)).result)
  }
  publishComputerDeviceStores(createComputerRows(published))
  return published
}
