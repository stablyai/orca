import { execFile } from 'node:child_process'
import { executeHostedCommand } from './hosted-command-execution'
import type { HostedCommandEvent, HostedCommandMessage } from './hosted-command-protocol'

const port: {
  on(event: 'message', listener: (event: { data: HostedCommandMessage }) => void): void
  postMessage(event: HostedCommandEvent): void
} = process.parentPort
const ownerPath = process.argv[2]
const cancelById = new Map<number, () => void>()

execFile(ownerPath, ['--supports-read-command'], { timeout: 2_000, maxBuffer: 1_024 }, (error) => {
  if (error) {
    port.postMessage({ type: 'unavailable' })
    return
  }
  port.on('message', ({ data }) => {
    if (data.type === 'cancel') {
      cancelById.get(data.id)?.()
      return
    }
    const { request } = data
    let terminated = false
    const cancel = executeHostedCommand(ownerPath, request, (event) => {
      if (event.type === 'terminated' || (event.type === 'result' && event.terminated)) {
        terminated = true
        cancelById.delete(request.id)
      }
      port.postMessage(event)
    })
    if (!terminated) {
      cancelById.set(request.id, cancel)
    }
  })
  port.postMessage({ type: 'ready' })
})
