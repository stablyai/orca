import type { ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { createIncrementalNdjsonFramer } from '../../../shared/json-stream/main-process-ndjson-framer'
import {
  parseWorkerLifecycleNativeEvent,
  type WorkerLifecycleNativeEvent
} from './worker-lifecycle-native-protocol'

export function observeWorkerLifecycleNativeOutput(
  child: Pick<ChildProcess, 'stdin' | 'stdout' | 'stderr'>,
  onEvent: (event: WorkerLifecycleNativeEvent) => void,
  close: () => void
): void {
  let receivedBytes = 0
  let stderrBytes = 0
  const decoder = new StringDecoder('utf8')
  const framer = createIncrementalNdjsonFramer(
    (value) => {
      const event = parseWorkerLifecycleNativeEvent(value)
      if (event) {
        onEvent(event)
      } else {
        close()
      }
    },
    close,
    { maxLineBytes: 64 * 1024 }
  )
  child.stdout?.on('data', (chunk: Buffer) => {
    receivedBytes += chunk.length
    if (receivedBytes > 16 * 1024 * 1024) {
      close()
      return
    }
    try {
      framer.feed(decoder.write(chunk))
    } catch {
      close()
    }
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBytes += chunk.length
    if (stderrBytes > 64 * 1024) {
      close()
    }
  })
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream?.on('error', close)
  }
}
