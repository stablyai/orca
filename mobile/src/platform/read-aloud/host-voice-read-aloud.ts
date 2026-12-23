import { useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { runRpcOperation } from '../../transport/rpc/rpc-operation'
import { createHostVoiceEngine } from './host-voice-engine'
import { createPageAudioPlayer, type PageAudioPlayer } from './page-audio-player'
import { MobileReadAloudClientContext } from './read-aloud-client-context'
import {
  engineAvailability,
  verdictFromStatusError,
  type VoiceAvailabilityVerdict
} from './read-aloud-availability'
import type { ReadAloudEngine } from './read-aloud-contract'
import { readAloudServerStatusRead, readAloudSynthesize } from './read-aloud-operations'

// One element for the whole page, so a newer reply's tap reuses the element an older one unlocked.
let pagePlayer: PageAudioPlayer | null = null
const player = (): PageAudioPlayer => (pagePlayer ??= createPageAudioPlayer())

// No voice server, or a failed read: asked again when a button next mounts, but no sooner than this.
const STATUS_RETRY_MS = 30_000

// Whether a host has a voice server, read on first use and again on every reconnect.
type Availability = {
  ready: boolean
  reading: boolean
  /** Asked again mid-read: that read may be on a connection already replaced. */
  stale: boolean
  unreadySince: number | null
  listeners: Set<() => void>
}
const availabilityByClient = new WeakMap<RpcClient, Availability>()

async function readAvailability(client: RpcClient, entry: Availability): Promise<void> {
  if (entry.reading) {
    entry.stale = true
    return
  }
  entry.reading = true
  let verdict: VoiceAvailabilityVerdict
  try {
    verdict = {
      kind: 'status',
      status: await runRpcOperation(client, readAloudServerStatusRead, null)
    }
  } catch (error) {
    verdict = verdictFromStatusError(error)
  }
  entry.reading = false
  if (entry.stale) {
    entry.stale = false
    return readAvailability(client, entry)
  }
  const ready = engineAvailability(verdict)
  // A server can be saved on the computer at any time, without the phone reconnecting.
  entry.unreadySince = ready ? null : Date.now()
  setReady(entry, ready)
}

function setReady(entry: Availability, ready: boolean): void {
  if (entry.ready !== ready) {
    entry.ready = ready
    entry.listeners.forEach((listener) => listener())
  }
}

function subscribeAvailability(client: RpcClient, listener: () => void): () => void {
  let entry = availabilityByClient.get(client)
  if (!entry) {
    const created: Availability = {
      ready: false,
      reading: false,
      stale: false,
      unreadySince: null,
      listeners: new Set()
    }
    entry = created
    availabilityByClient.set(client, created)
    // The host may have gained, changed or lost its voice server while the phone was away.
    client.onStateChange((state) => {
      if (state === 'connected') {
        void readAvailability(client, created)
      }
    })
    void readAvailability(client, created)
  } else if (entry.unreadySince !== null && Date.now() - entry.unreadySince >= STATUS_RETRY_MS) {
    void readAvailability(client, entry)
  }
  const current = entry
  current.listeners.add(listener)
  return () => current.listeners.delete(listener)
}

function hostVoiceLost(client: RpcClient): void {
  const entry = availabilityByClient.get(client)
  if (entry) {
    setReady(entry, false)
    void readAvailability(client, entry)
  }
}

/** The chat's host voice when that host has a voice server; otherwise `fallback`. */
export function useHostVoiceEngine(fallback: ReadAloudEngine): ReadAloudEngine {
  const client = useContext(MobileReadAloudClientContext)
  const subscribe = useCallback(
    (listener: () => void) => (client ? subscribeAvailability(client, listener) : () => {}),
    [client]
  )
  const ready = useSyncExternalStore(subscribe, () =>
    client ? availabilityByClient.get(client)?.ready === true : false
  )
  return useMemo(
    () =>
      ready && client
        ? createHostVoiceEngine({
            synthesize: (text) => runRpcOperation(client, readAloudSynthesize, { text }),
            player: player(),
            fallback,
            onHostVoiceLost: () => hostVoiceLost(client)
          })
        : fallback,
    [ready, client, fallback]
  )
}
