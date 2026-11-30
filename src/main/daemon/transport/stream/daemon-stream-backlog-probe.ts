import type { DaemonClientConnections } from '../../server/daemon-client-connections'
import type { DaemonStreamDataBatcher } from './daemon-stream-data-batcher'
import type { BackgroundTransientFactRelay } from './daemon-background-transient-facts'
/** Set ORCA_DAEMON_STREAM_BACKLOG_FILE to append queue and socket diagnostics as JSONL. */
import { appendFile } from 'node:fs/promises'

let appendQueue: Promise<void> = Promise.resolve()

function enqueueAppend(filePath: string, line: string): void {
  appendQueue = appendQueue
    .then(() => appendFile(filePath, line))
    .catch(() => {
      // Diagnostics must never break the daemon.
    })
}

export type StreamBacklogClientSample = {
  clientId: string
  socketBufferedBytes: number
  batcherQueuedChars: number
}

export type StreamBacklogSample = {
  clients: StreamBacklogClientSample[]
  backgroundedSessionIdSuffixes?: string[]
}

const SAMPLE_INTERVAL_MS = 250

/** Interleave pacing changes with periodic backlog samples. */
export function recordDaemonStreamBacklogEvent(
  event: string,
  detail: Record<string, unknown>
): void {
  const filePath = process.env.ORCA_DAEMON_STREAM_BACKLOG_FILE
  if (!filePath) {
    return
  }
  enqueueAppend(filePath, `${JSON.stringify({ atMs: Date.now(), event, ...detail })}\n`)
}

export function startDaemonStreamBacklogProbe(sample: () => StreamBacklogSample): () => void {
  const filePath = process.env.ORCA_DAEMON_STREAM_BACKLOG_FILE
  if (!filePath) {
    return () => {}
  }
  const timer = setInterval(() => {
    try {
      enqueueAppend(filePath, `${JSON.stringify({ atMs: Date.now(), ...sample() })}\n`)
    } catch {
      // Diagnostics must never break the daemon.
    }
  }, SAMPLE_INTERVAL_MS)
  timer.unref?.()
  return () => clearInterval(timer)
}

export function daemonClientBacklogSampler(
  connections: DaemonClientConnections,
  batcher: DaemonStreamDataBatcher,
  relay: BackgroundTransientFactRelay
): () => StreamBacklogSample {
  return () => ({
    clients: Array.from(connections.values(), (client) => ({
      clientId: client.clientId,
      socketBufferedBytes: client.streamSocket?.writableLength ?? 0,
      batcherQueuedChars: batcher.queuedCharsForClient(client.clientId)
    })),
    backgroundedSessionIdSuffixes: relay.backgroundedSessionIdSuffixes()
  })
}
