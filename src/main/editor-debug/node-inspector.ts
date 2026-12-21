import { fileURLToPath, pathToFileURL } from 'node:url'
import WebSocket from 'ws'
import type { DebugStep, ScriptPause } from '../../shared/editor/script-debug'
import type { Debugger, Runtime } from 'node:inspector'

const methods: Record<DebugStep, string> = {
  continue: 'Debugger.resume',
  next: 'Debugger.stepOver',
  in: 'Debugger.stepInto',
  out: 'Debugger.stepOut'
}

export function connectInspector(
  url: string,
  file: string,
  lines: number[],
  pause: (data: ScriptPause) => void,
  fail: (error: Error) => void
) {
  const socket = new WebSocket(url, { maxPayload: 8 * 1024 * 1024 })
  const scripts = new Map<string, string>()
  let id = 0
  let closed = false
  const pending = new Map<number, (result: { result?: Runtime.PropertyDescriptor[] }) => void>()
  function send(
    method: string,
    params = {},
    done?: (result: { result?: Runtime.PropertyDescriptor[] }) => void
  ) {
    if (closed || socket.readyState !== WebSocket.OPEN) {
      return
    }
    id++
    if (done) {
      pending.set(id, done)
    }
    socket.send(JSON.stringify({ id, method, params }))
  }
  socket.on('error', (error) => {
    if (!closed) {
      fail(error)
    }
  })
  socket.on('close', () => {
    if (!closed) {
      fail(new Error('Inspector disconnected'))
    }
  })
  socket.on('open', () => {
    send('Runtime.enable')
    send('Debugger.enable')
    for (const line of lines) {
      send('Debugger.setBreakpointByUrl', { url: pathToFileURL(file).href, lineNumber: line - 1 })
    }
    send('Runtime.runIfWaitingForDebugger')
  })
  socket.on('message', (raw) => {
    try {
      const message = JSON.parse(raw.toString())
      if (message.error) {
        throw new Error(message.error.message)
      }
      if (message.id) {
        pending.get(message.id)?.(message.result)
        pending.delete(message.id)
      } else if (message.method === 'Debugger.scriptParsed') {
        const { scriptId, url } = message.params
        if (url.startsWith('file:')) {
          scripts.set(scriptId, fileURLToPath(url))
        }
      } else if (message.method === 'Debugger.paused') {
        const frames: Debugger.CallFrame[] = message.params.callFrames
        const stack = frames.slice(0, 32).map((frame) => ({
          file: scripts.get(frame.location.scriptId) ?? frame.url,
          line: frame.location.lineNumber + 1,
          name: frame.functionName || '<module>'
        }))
        const scope = frames[0]?.scopeChain.find(
          (entry) => entry.type === 'local' || entry.type === 'script' || entry.type === 'module'
        )
        if (!scope?.object.objectId) {
          pause({ stack, variables: [] })
          return
        }
        send(
          'Runtime.getProperties',
          { objectId: scope.object.objectId, ownProperties: true },
          ({ result }) => {
            const variables = (result ?? []).slice(0, 80).map(({ name, value }) => {
              const display = value?.description ?? value?.value ?? value?.type ?? '…'
              return `${name.slice(0, 100)} = ${String(display).slice(0, 240)}`
            })
            pause({ stack, variables })
          }
        )
      }
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)))
    }
  })
  return {
    step: (action: DebugStep) => send(methods[action]),
    close() {
      closed = true
      socket.terminate()
    }
  }
}
