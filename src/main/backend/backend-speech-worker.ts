import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import type { SpawnSttChild } from '../speech/stt-worker-cpu-fallback'
import { SttWorkerChildProcess, type SttWorkerRequest } from '../speech/stt-worker-process'

const SPEECH_PROCESS_TIMEOUT_MS = 10_000
let nextId = 0
const waiting = new Map<number, (port: Electron.MessagePortMain) => void>()

export function acceptSpeechPort(id: number, port: Electron.MessagePortMain): void {
  const accept = waiting.get(id)
  if (accept) {
    accept(port)
  } else {
    port.close()
  }
}

export function backendSpeechSpawner(
  control: Pick<BackendPortRpc, 'call'> & { readonly isClosed?: boolean }
): SpawnSttChild {
  return ({ cpuOnly }) => {
    const id = ++nextId
    let port: Electron.MessagePortMain | undefined
    let refused = false
    let stopping: Promise<number> | undefined
    // The GPU fallback posts its existing replay synchronously when replacing the worker.
    const pending: { message: SttWorkerRequest; audio?: Electron.MessagePortMain }[] = []
    let timer: NodeJS.Timeout | undefined
    const detach = (): void => {
      clearTimeout(timer)
      waiting.delete(id)
      for (const entry of pending) {
        entry.audio?.close()
      }
      pending.length = 0
    }
    function stop(): Promise<number> {
      if (stopping) {
        return stopping
      }
      detach()
      // A driver can outlive the kill. Main keeps reaping it even after this caller gives up.
      const abort = new AbortController()
      timer = setTimeout(() => abort.abort(), SPEECH_PROCESS_TIMEOUT_MS)
      stopping = control
        .call('speech.process', { op: 'stop', id }, abort.signal)
        .then((code) => {
          if (typeof code !== 'number') {
            throw new Error('Speech process exit was not confirmed')
          }
          return code
        })
        .finally(() => clearTimeout(timer))
        .catch((error: unknown) => {
          if (control.isClosed) {
            return 1
          }
          stopping = undefined
          // If main keeps refusing, a responsive recognizer also exits on control-port close.
          if (refused) {
            port?.close()
          }
          refused = true
          throw error
        })
      if (!port) {
        worker.receiveExit(1)
      }
      return stopping
    }
    function stopDetached(): void {
      void stop().catch((error: unknown) => {
        port?.close()
        console.warn('[speech] Could not stop recognizer:', error)
      })
    }
    const worker = new SttWorkerChildProcess({
      send(message) {
        if (port) {
          port.postMessage(message)
        } else {
          pending.push({ message })
        }
      },
      sendPort(message, audio) {
        if (!port) {
          pending.push({ message, audio })
          return
        }
        port.postMessage(message, [audio])
      },
      kill: stop,
      waitForExit: stop
    })
    waiting.set(id, (link) => {
      port = link
      link.on('message', ({ data }) => worker.receiveMessage(data))
      link.once('close', () => {
        worker.receiveExit(1)
        stopDetached()
      })
      link.start()
      try {
        for (const entry of pending) {
          link.postMessage(entry.message, entry.audio ? [entry.audio] : [])
          entry.audio = undefined
        }
      } catch {
        stopDetached()
        return
      }
      detach()
    })
    void control.call('speech.process', { op: 'start', id, cpuOnly }).then(
      () => {
        // A new core may have waited for the previous recognizer to exit before launch.
        if (waiting.has(id)) {
          timer = setTimeout(stopDetached, SPEECH_PROCESS_TIMEOUT_MS)
        }
      },
      () => {
        if (!port) {
          stopDetached()
        }
      }
    )
    return worker
  }
}
