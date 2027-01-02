import type { DaemonConnectionErrorCode } from './daemon-connection-error'

export type HelloMessage = {
  type: 'hello'
  version: number
  token: string
  clientId: string
  /** `tool-relay`: the app's connection for one held tool relay front connection (`frontConnectionId`). */
  role: 'control' | 'stream' | 'tool-relay'
  frontConnectionId?: string
  /** Stream framing the client can read. Daemons that predate it ignore it and stay on NDJSON. */
  streamFraming?: string
  /** Sent on control hellos by apps that reattach Windows kept agents; an older one can't. */
  windowsProviderRelay?: true
}

export type DaemonRuntime = 'bun' | 'node'

export type DaemonEndpointIdentity = {
  pid: number
  startedAtMs: number
  launchNonce: string
  /** Optional launch metadata. Absent from daemons that predate it; readers must fall back. */
  entryPath?: string
  appVersion?: string
  runtime?: DaemonRuntime
  spawnerExecPath?: string
  providerSpawn?: true
  /** Serves the relay RPCs (v63+); absent on Windows until agents can be tied to the daemon. */
  providerRelay?: true
  /** Honors `relaySpawn`'s `keep` and sends `relayKept` lines on attach. */
  providerRelayKeep?: true
  /** Takes several relays' acks in one `relayAcks`; without it the app sends `relayAck` each. */
  providerRelayAcks?: true
  /** Holds a loopback tool relay front for the agents it keeps (`toolRelayFrontOpen`). */
  toolRelayFront?: true
  /** Supports attachment-scoped byte-credit delivery windows (`initialCreditBytes` and `attachmentId` on `relayAttach`). */
  providerRelayFlowControl?: true
  /** Holds Pi `extension_ui_request` dialogs until `extension_ui_response` or `agent_end`. */
  providerRelayTypedDialogs?: true
  /** Bounds start-only / unendable detached relay work groups by the detached cap. */
  providerRelayUnendableCap?: true
  /** Honors `shellStartupArgs` and interactive startup-command readiness barrier on `createOrAttach`. */
  shellStartupPlan?: true
  /** Windows: daemon owns its kill-on-close host job through a releasable handle for live handover. */
  windowsReleasableHostJob?: true
  retainedForChats?: true
  /** Original launch socket/token paths when the daemon rebound from a staged endpoint. */
  launchSocketPath?: string
  launchTokenPath?: string
}

export type HelloResponse = {
  type: 'hello'
  ok: boolean
  error?: string
  /** Absent from daemons that predate it. */
  connectionErrorCode?: DaemonConnectionErrorCode
  daemonIdentity?: DaemonEndpointIdentity
  /** Echoed only when the daemon switches this stream socket to that framing after this line. */
  streamFraming?: string
  /** How this daemon's live emulators resize (daemon-history-replay-pty.ts); absent means xterm's. */
  resizeModel?: string
  /** Opt-in screen projection support, advertised on the authenticated control connection. */
  visibleProjectionSnapshots?: true
  numberedInput?: true
  /** Empty `write` requests with `claimFocus: true` wait for `?1004` focus recovery without recording input. */
  inputFocusClaim?: true
}

export const CONTROL_HELLO_CAPABILITIES = {
  visibleProjectionSnapshots: true,
  numberedInput: true,
  inputFocusClaim: true
} as const
