import { MessagePort } from 'node:worker_threads'
import { errorMessage } from '../../../../shared/errors/error-message'
import { VibeHistoryLease } from './vibe-history-lease'
import type { VibeLeaseResponse } from './vibe-history-worker-lease'

type Request =
  | { type: 'start'; command: string; env: NodeJS.ProcessEnv }
  | { type: 'release' | 'read' }
  | { type: 'write'; data: string }

export function createVibeHistoryWorkerOwner() {
  const leases = new Set<VibeHistoryLease>()
  return {
    accept(message: { type?: string; port?: MessagePort }): void {
      if (message?.type !== 'vibe-history-lease' || !(message.port instanceof MessagePort)) {
        return
      }
      const port = message.port
      const lease = new VibeHistoryLease()
      let child: Awaited<ReturnType<VibeHistoryLease['start']>> | undefined
      let output: AsyncIterator<Uint8Array> | undefined
      leases.add(lease)
      const error = (cause: unknown) =>
        port.postMessage({
          error: errorMessage(cause),
          code: cause instanceof Error && 'code' in cause ? String(cause.code) : undefined
        } satisfies VibeLeaseResponse)
      void lease.home.then(
        (home) => port.postMessage({ home }),
        (cause: unknown) => {
          leases.delete(lease)
          error(cause)
        }
      )
      port.on('message', async (request: Request) => {
        try {
          if (request.type === 'release') {
            await lease.release()
            leases.delete(lease)
            port.postMessage({ released: true })
            port.close()
          } else if (request.type === 'start') {
            child = await lease.start(request.command, request.env)
            void child.failed.then((failure) => port.postMessage({ failed: failure.message }))
            output = child.stdout[Symbol.asyncIterator]()
            port.postMessage({ started: true })
          } else if (request.type === 'read' && output) {
            const chunk = await output.next()
            if (chunk.done) {
              port.postMessage({ output: null })
            } else {
              const bytes = Uint8Array.from(chunk.value)
              port.postMessage({ output: bytes }, [bytes.buffer])
            }
          } else if (request.type === 'write') {
            child?.stdin.write(request.data)
          }
        } catch (cause) {
          if (request.type === 'read' || request.type === 'write') {
            port.postMessage({ failed: errorMessage(cause) })
          } else {
            error(cause)
          }
        }
      })
    },
    async retired(): Promise<void> {
      await Promise.all([...leases].map((lease) => lease.release(true)))
      leases.clear()
    }
  }
}
