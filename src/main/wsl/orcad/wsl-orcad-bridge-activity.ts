/**
 * The bridged loopback sockets a WSL host's listener carries (the desktop's own control and
 * request connections), read as a liveness watch so no extra wsl.exe bridge is held just to see
 * orcad exit. The guest ending the last open socket means orcad closed it or exited; anything it
 * means for certain is settled by the supervisor's verify.
 */
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import type { WslOrcadWatch } from './wsl-orcad-watch'
import { noteWslDistroMayHaveStopped } from '../discovery/wsl-background-distro-gate'
import { noteWslOrcadBridgeDrop } from './wsl-orcad-bridge-drops'
import { trackWslChannelAskedEnd } from '../execution/wsl-channel-asked-end'

export type WslOrcadBridgeChannelEvents = {
  proving(): boolean
  opened(): void
  /** The guest side ended a bridge that the desktop was not closing: its distro may be stopping. */
  dropped(): void
  /** When a bridge last dropped (performance.now()); -Infinity if none did. */
  lastDropAt(): number
  /** `byGuest` when the guest side ended first, unless it was answering the desktop's close. */
  ended(byGuest: boolean): void
}

/**
 * For the desktop's WebSocket close (a masked close frame, which the server answers by ending
 * first): the server's answer, the same payload unmasked. Null for anything else.
 */
function webSocketCloseReply(chunk: unknown): Buffer | null {
  if (
    !(chunk instanceof Uint8Array) ||
    chunk[0] !== 0x88 ||
    chunk[1] === undefined ||
    chunk[1] < 0x80 ||
    chunk.length !== 6 + (chunk[1] & 0x7f)
  ) {
    return null
  }
  const payload = chunk.subarray(6).map((byte, index) => byte ^ chunk[2 + (index % 4)]!)
  return Buffer.from([0x88, payload.length, ...payload])
}

/** Reports a bridge channel's lifetime; a close or stdin EOF from the desktop is not the guest's. */
export function observeWslOrcadBridgeChannel(
  channel: RemoteCommandChannel,
  events: WslOrcadBridgeChannelEvents
): RemoteCommandChannel {
  let closedLocally = false
  const close = channel.close.bind(channel)
  channel.close = () => {
    closedLocally = true
    close()
  }
  let closeReply: Buffer | null = null
  const write = channel._write.bind(channel)
  channel._write = (chunk, encoding, done) => {
    closeReply ??= webSocketCloseReply(chunk)
    write(chunk, encoding, done)
  }
  // Only a live server answers a close; a stopped distro, or a server that hung, just ends.
  let closeAnswered = false
  const push = channel.push.bind(channel)
  channel.push = (chunk, encoding) => {
    closeAnswered ||=
      closeReply !== null &&
      chunk instanceof Uint8Array &&
      closeReply.equals(chunk.subarray(-closeReply.length))
    return push(chunk, encoding)
  }
  // Decided when the guest's output ends: by then the desktop may already be hanging up in turn.
  const guestFirst = (): boolean => !closedLocally && !channel.writableEnded
  let byGuest: boolean | null = null
  const settleEnd = (): boolean => {
    if (byGuest === null) {
      byGuest = guestFirst()
      if (byGuest && closeReply === null) {
        events.dropped()
      }
    }
    return byGuest
  }
  channel.once('end', settleEnd)
  events.opened()
  channel.once('exit', (code: number | null) =>
    events.ended(settleEnd() && !(closeAnswered && code === 0))
  )
  return channel
}

// The bridge script's own exits: 0 on every path (orcad closed, refused, stdin ended), 127 without Node.
const WSL_ORCAD_BRIDGE_SCRIPT_EXITS: readonly (number | null)[] = [0, 127]

/**
 * A bridge's wsl.exe ended with no exit of its script's own, and the desktop had not asked it to
 * end when it first showed its death (wsl-channel-asked-end): killed under it, as by `wsl --terminate`. Notes the stop even while other bridges still prove the distro
 * runs (their exits land up to ~5 ms later), so the next dial reads the list instead of trusting them.
 */
export function noteWslOrcadBridgeKilledUnasked(
  channel: RemoteCommandChannel,
  distro: string
): RemoteCommandChannel {
  const askedEnd = trackWslChannelAskedEnd(channel)
  channel.once('exit', (code: number | null) => {
    if (!askedEnd() && !WSL_ORCAD_BRIDGE_SCRIPT_EXITS.includes(code)) {
      noteWslOrcadBridgeDrop(distro, 'bridge_killed')
      noteWslDistroMayHaveStopped(distro)
    }
  })
  return channel
}

/** Exit signals this close together are one orcad exit, or one-shot sockets coming and going. */
export const WSL_ORCAD_BRIDGE_EXIT_COOLDOWN_MS = 2_000

type ActivityListener = (kind: 'exit' | 'idle') => void

export class WslOrcadBridgeActivity {
  private readonly live = new Map<string, number>()
  private readonly listeners = new Map<string, Set<ActivityListener>>()
  private readonly lastExitAt = new Map<string, number>()
  private readonly lastDropAt = new Map<string, number>()

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** `onExit`: the filtered signal that orcad (or its distro) went away, never a normal close. */
  events(environmentId: string, onExit?: () => void): WslOrcadBridgeChannelEvents {
    const key = environmentId
    return {
      proving: () => this.openSockets(key) > 0,
      opened: () => this.live.set(key, (this.live.get(key) ?? 0) + 1),
      dropped: () => this.lastDropAt.set(key, performance.now()),
      lastDropAt: () => this.lastDropAt.get(key) ?? -Infinity,
      ended: (byGuest) => {
        const live = Math.max(0, (this.live.get(key) ?? 0) - 1)
        this.live.set(key, live)
        if (live > 0) {
          return
        }
        // orcad exiting ends every socket at once; ending one while another stays open is a
        // normal close, which a WebSocket lets the server finish first, so it reads as guest-ended.
        // Leading-edge cooldown: a burst of one-shot sockets with none held is one verify, not many.
        const last = this.lastExitAt.get(key)
        const exit =
          byGuest && (last === undefined || this.now() - last >= WSL_ORCAD_BRIDGE_EXIT_COOLDOWN_MS)
        if (exit) {
          this.lastExitAt.set(key, this.now())
          onExit?.()
        }
        for (const listener of Array.from(this.listeners.get(key) ?? [])) {
          listener(exit ? 'exit' : 'idle')
        }
      }
    }
  }

  /** How many of the desktop's sockets to this host are bridged right now. */
  openSockets(environmentId: string): number {
    return this.live.get(environmentId) ?? 0
  }

  /**
   * A watch that fires once when the guest ends the last open bridged socket, proves only while
   * one is open, and reports each time the last one closes any other way (no socket left to prove).
   */
  watch(environmentId: string): WslOrcadWatch {
    const key = environmentId
    const listeners = this.listeners.get(key) ?? new Set<ActivityListener>()
    this.listeners.set(key, listeners)
    let onExit: ((code: number | null) => void) | null = null
    let onIdle: (() => void) | null = null
    const listener: ActivityListener = (kind) => {
      if (kind === 'idle') {
        onIdle?.()
        return
      }
      const exit = onExit
      close()
      exit?.(null)
    }
    const close = (): void => {
      listeners.delete(listener)
      onExit = onIdle = null
    }
    listeners.add(listener)
    return {
      signal: 'ready',
      onExit: (exit) => {
        onExit = exit
      },
      onIdle: (idle) => {
        onIdle = idle
      },
      close,
      proving: () => (this.live.get(key) ?? 0) > 0
    }
  }
}

/** Probes the port with a short-lived bridge, then watches the desktop's own bridged sockets. */
export async function probeThenWatchWslOrcadBridges(
  probe: () => Promise<WslOrcadWatch>,
  activity: WslOrcadBridgeActivity,
  environmentId: string
): Promise<WslOrcadWatch> {
  const probed = await probe()
  if (probed.signal !== 'ready') {
    return probed
  }
  probed.close()
  return activity.watch(environmentId)
}

/**
 * The connector's bridge events: the guest ending the last bridge (the filtered exit, never a
 * normal one-shot or WebSocket close) is the first sign the distro may have stopped, so later
 * dials and reachability re-read rather than trust a cached "running".
 */
export function wslHostBridgeEvents(
  activity: WslOrcadBridgeActivity,
  bridge: { environmentId: string; distro: string }
): WslOrcadBridgeChannelEvents {
  return activity.events(bridge.environmentId, () => noteWslDistroMayHaveStopped(bridge.distro))
}
