import type { RestoredPane, RestoredPaneStartPorts, StartedPty } from './restored-pane-start'

export type RecordedPaneStart = { pane: RestoredPane; pty: StartedPty }

/** Records a pane's started terminal and forgets those of closed panes, whose terminals ended. */
export function recordPaneStart(
  started: Map<string, RecordedPaneStart>,
  ports: Pick<RestoredPaneStartPorts, 'isLive' | 'boundPtyId'>,
  key: string,
  start: RecordedPaneStart
): void {
  for (const [other, { pane, pty }] of started) {
    // Not live alone is no proof: an open pane's terminal can still connect before its bind lands.
    if (!ports.isLive(pty.id) && ports.boundPtyId(pane) === null) {
      started.delete(other)
    }
  }
  started.set(key, start)
}
