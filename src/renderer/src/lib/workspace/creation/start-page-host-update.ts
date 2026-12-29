import type { RemoteServerUpdateEntry } from '#shared/remote-runtime/host-updates/remote-server-update-entry'

/** What the host's Orca is too old for: starting anything, or opening a chat. */
export type StartPageHostUpdateNeed = 'start' | 'chat'

export type StartPageHostUpdate = {
  hostName: string
  /** Null once the host can do it all, while the update that got it there still runs. */
  need: StartPageHostUpdateNeed | null
  /** Null for a host the update check does not cover, such as a WSL host. */
  entry: RemoteServerUpdateEntry | null
  checking: boolean
  /** From the press on, so nothing shows the last outcome before the new run reports. */
  running: boolean
  onUpdate: () => void
}
