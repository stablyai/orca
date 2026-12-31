import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import type { SpawnSttChild } from '../speech/stt-worker-cpu-fallback'
import { SttWorkerChildProcess, type SttWorkerRequest } from '../speech/stt-worker-process'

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

export function backendSpeechSpawner(control: Pick<BackendPortRpc, 'call'>): SpawnSttChild {
  return ({ cpuOnly }) => {
    const id = ++nextId
    let port: Electron.MessagePortMain | undefined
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
      detach()
      stopping ??= control.call('speech.process', { op: 'stop', id }).then(
        (code) => (typeof code === 'number' ? code : 1),
        () => 1
      )
      if (!port) {
        worker.receiveExit(1)
      }
      return stopping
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
        void stop()
      })
      link.start()
      try {
        for (const entry of pending) {
          link.postMessage(entry.message, entry.audio ? [entry.audio] : [])
          entry.audio = undefined
        }
      } catch {
        void stop()
      } finally {
        detach()
      }
    })
    void control.call('speech.process', { op: 'start', id, cpuOnly }).then(
      () => {
        // A new core may have waited for the previous recognizer to exit before launch.
        if (!port && !stopping) {
          timer = setTimeout(() => void stop(), 10000)
        }
      },
      () => {
        if (!port) {
          void stop()
        }
      }
    )
    return worker
  }
}
