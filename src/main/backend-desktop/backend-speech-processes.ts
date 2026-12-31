import { MessageChannelMain, type UtilityProcess } from 'electron'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { z } from 'zod'
import { isBackendProcessAlive } from './backend-desktop-capabilities'

const request = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    z.object({ op: z.literal('start'), id: z.number().int().positive(), cpuOnly: z.boolean() }),
    z.object({ op: z.literal('stop'), id: z.number().int().positive() })
  ])
)

// A replacement core must not load a second model while the old driver is still exiting.
const retiring = new Set<Promise<number>>()

export function createBackendSpeechProcesses(
  core: Pick<UtilityProcess, 'postMessage'>,
  current: () => boolean
) {
  const jobs = new Map<number, () => Promise<number>>()
  let closed = false

  return {
    dispose(): void {
      if (closed) {
        return
      }
      closed = true
      for (const stop of jobs.values()) {
        const exit = stop()
        retiring.add(exit)
        void exit.then(() => retiring.delete(exit))
      }
    },
    async handle(params: unknown): Promise<number | null> {
      const command = request.parse(params)
      const { id } = command
      if (command.op === 'stop') {
        return jobs.get(id)?.() ?? 0
      }
      if (closed || !current() || jobs.has(id)) {
        throw new Error('Speech process unavailable')
      }
      let canceled = false
      let started = false
      jobs.set(id, async () => {
        canceled = true
        return 0
      })
      try {
        const { forkSttUtilityProcess } = await import('../speech/stt-worker-utility-process')
        await Promise.all(retiring)
        if (closed || canceled || !current()) {
          throw new Error('Speech process retired')
        }
        const { port1, port2 } = new MessageChannelMain()
        let child: UtilityProcess
        try {
          child = forkSttUtilityProcess(command)
        } catch (error) {
          port1.close()
          port2.close()
          throw error
        }
        const exit = Promise.withResolvers<number>()
        let pid = child.pid
        let sweep: NodeJS.Timeout | undefined
        const finish = (code: number): void => {
          clearTimeout(sweep)
          jobs.delete(id)
          exit.resolve(code)
          // A refused stop has no RPC reply. Confirm spontaneous exits over the handoff channel.
          if (!sweep && !closed && current()) {
            try {
              core.postMessage({ type: 'speech-exit', id, code })
            } catch {
              // The core disconnected while the exit was being delivered.
            }
          }
        }
        child.once('exit', finish)
        child.once('spawn', () => {
          pid = child.pid
          if (sweep) {
            child.kill()
          }
        })
        const stop = (): Promise<number> => {
          if (!sweep) {
            let delay = 1000
            const confirm = (): void => {
              if (pid !== undefined && !isBackendProcessAlive(pid)) {
                finish(1)
              } else {
                delay = Math.min(delay * 2, 30000)
                sweep = setTimeout(confirm, delay)
                sweep.unref()
                child.kill()
              }
            }
            sweep = setTimeout(confirm, delay)
            sweep.unref()
            child.kill()
          }
          return exit.promise
        }
        jobs.set(id, stop)
        started = true
        try {
          child.postMessage('speech-control', [port1])
          core.postMessage({ type: 'speech-worker', id }, [port2])
        } catch (error) {
          port1.close()
          port2.close()
          // A rejected start must not leave a process whose exit the core still needs to await.
          await stop()
          throw error
        }
        return null
      } finally {
        if (!started) {
          jobs.delete(id)
        }
      }
    }
  }
}
