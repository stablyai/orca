import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import type { SpawnSttChild } from '../speech/stt-worker-cpu-fallback'
import { SttWorkerChildProcess, type SttWorkerRequest } from '../speech/stt-worker-process'

let nextId = 0
const waiting = new Map<number, (port: Electron.MessagePortMain) => void>()
const exits = new Map<number, (code: number) => void>()

export function acceptSpeechExit(id: number, code: number): void {
  exits.get(id)?.(code)
}

export function acceptSpeechPort(id: number, port: Electron.MessagePortMain): void {
  const accept = waiting.get(id)
  if (accept) {
    accept(port)
  } else {
    port.close()
  }
}

export function backendSpeechSpawner(
  control: Pick<BackendPortRpc, 'call'> & { readonly connectionSignal?: AbortSignal }
): SpawnSttChild {
  return ({ cpuOnly }) => {
    const id = ++nextId
    let port: Electron.MessagePortMain | undefined
    const exit = Promise.withResolvers<number>()
    let stopping = false
    const disconnect = (): void => finish(1)
    function finish(code: number): void {
      exits.delete(id)
      control.connectionSignal?.removeEventListener('abort', disconnect)
      exit.resolve(code)
    }
    exits.set(id, finish)
    control.connectionSignal?.addEventListener('abort', disconnect, { once: true })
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
      if (!stopping && exits.has(id)) {
        stopping = true
        const refused = (): void => {
          stopping = false
          // Closing our end asks the recognizer to exit. Only main can confirm that it did.
          port?.close()
        }
        void control
          .call('speech.process', { op: 'stop', id })
          .then((code) => (typeof code === 'number' ? finish(code) : refused()), refused)
      }
      if (!port) {
        worker.receiveExit(1)
      }
      return exit.promise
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
      link.once('close', () => worker.receiveExit(1))
      link.start()
      try {
        for (const entry of pending) {
          link.postMessage(entry.message, entry.audio ? [entry.audio] : [])
          entry.audio = undefined
        }
      } catch {
        void stop()
        return
      }
      detach()
    })
    void control.call('speech.process', { op: 'start', id, cpuOnly }).then(
      () => {
        // A new core may have waited for the previous recognizer to exit before launch.
        if (waiting.has(id)) {
          timer = setTimeout(() => void stop(), 10000)
        }
      },
      () => {
        if (!port) {
          detach()
          finish(1)
          worker.receiveExit(1)
        }
      }
    )
    return worker
  }
}
