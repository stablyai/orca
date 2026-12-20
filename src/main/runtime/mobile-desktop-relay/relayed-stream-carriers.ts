/** terminal-stream-id renumbers result/header ids; none carries no id (one phone screencast at a time).
 * phone-binary-frames: a phone's input has no route, so it is refused; a paired desktop/web client's
 * runs on a binary channel the relay routes (relayed-binary-lanes.ts). */
export type RelayedStreamCarrier = 'terminal-stream-id' | 'none' | 'phone-binary-frames'

export const RELAYED_STREAM_CARRIERS: ReadonlyMap<string, RelayedStreamCarrier> = new Map([
  ['terminal.subscribe', 'terminal-stream-id'],
  ['terminal.multiplex', 'phone-binary-frames'],
  ['browser.screencast', 'none'],
  ['files.readStream', 'none'],
  ['files.readTerminalArtifactStream', 'none'],
  ['agentSession.subscribe', 'none'],
  ['agentSession.subscribeStatus', 'none'],
  ['agentSession.subscribeAvailability', 'none'],
  ['nativeChat.subscribe', 'none'],
  ['session.tabs.subscribe', 'none'],
  ['session.tabs.subscribeAll', 'none']
])
