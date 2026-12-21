import { spawnProcess } from '@orca/process-host'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createNdjsonParser } from '../../shared/json-stream/main-process-ndjson-framer'
import type {
  DebugStep,
  ScriptEvent,
  ScriptLaunch,
  ScriptPause
} from '../../shared/editor/script-debug'
import { pythonBridge } from './python-bridge'
import { connectInspector } from './node-inspector'

const pauseSchema = lazyZodSchema(() =>
  z.object({
    stack: z
      .array(
        z.object({
          file: z.string().max(4096),
          name: z.string().max(200),
          line: z.number().int().positive()
        })
      )
      .min(1)
      .max(32),
    variables: z.array(z.string().max(700)).max(80)
  })
)

export function startScriptSession(request: ScriptLaunch, emit: (event: ScriptEvent) => void) {
  const { file, cwd, env, runtime, args, breakpoints, debug } = request
  const node = runtime === 'node'
  const flags = !debug
    ? []
    : node
      ? ['--inspect-brk=127.0.0.1:0']
      : ['-I', '-u', '-c', pythonBridge]
  const child = spawnProcess({
    program: runtime,
    cwd,
    env: { ...process.env, ...env },
    detached: process.platform !== 'win32',
    args: [...flags, file, ...(debug && !node ? [JSON.stringify(breakpoints)] : []), ...args]
  })
  let buffer = ''
  let inspector: ReturnType<typeof connectInspector> | undefined
  let paused = false
  let stopped = false
  let outputLeft = 128 * 1024
  function output(text: string) {
    if (!stopped && outputLeft > 0) {
      const slice = text.slice(0, outputLeft)
      outputLeft -= slice.length
      emit({ type: 'output', text: slice + (outputLeft ? '' : '\n…') })
    }
  }
  function stop() {
    if (stopped) {
      return
    }
    stopped = true
    inspector?.close()
    void forceTerminateProcessTree(child)
  }
  function fail(error: Error) {
    output(error.message)
    stop()
  }
  function pause(data: ScriptPause) {
    if (!stopped) {
      paused = true
      emit({ type: 'pause', data })
    }
  }
  child.once('error', fail)
  child.once('close', (code) => {
    if (buffer) {
      output(buffer)
    }
    stopped = true
    inspector?.close()
    emit({ type: 'exit', code })
  })
  for (const stream of [child.stdin, child.stdout, child.stderr]) {
    stream.on('error', fail)
  }
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  if (debug && !node) {
    const parser = createNdjsonParser(
      (value) => {
        const result = pauseSchema.safeParse(value)
        if (result.success) {
          pause(result.data)
        } else {
          fail(result.error)
        }
      },
      fail,
      { maxLineBytes: 1024 * 1024 }
    )
    child.stdout.on('data', (text: string) => parser.feed(text))
  } else {
    child.stdin.end()
    child.stdout.on('data', output)
  }
  child.stderr.on('data', (text: string) => {
    if (!debug || !node || stopped) {
      output(text)
      return
    }
    buffer += text
    while (buffer.includes('\n')) {
      const end = buffer.indexOf('\n') + 1
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end)
      const match = /^Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36})$/.exec(
        line.trimEnd()
      )
      if (!inspector && match) {
        inspector = connectInspector(match[1], file, breakpoints, pause, fail)
      } else if (
        inspector &&
        line.trimEnd().endsWith('Waiting for the debugger to disconnect...')
      ) {
        const tail = line.slice(0, line.lastIndexOf('Waiting for the debugger to disconnect...'))
        if (tail) {
          output(tail)
        }
        inspector?.close()
      } else if (
        !line.startsWith('For help, see: https://nodejs.org/') &&
        !line.startsWith('Debugger attached.')
      ) {
        output(line)
      }
    }
    if (buffer.length > 4096) {
      output(buffer)
      buffer = ''
    }
  })
  return {
    stop,
    step(action: DebugStep) {
      if (!paused || stopped) {
        return
      }
      paused = false
      if (node) {
        inspector?.step(action)
      } else {
        child.stdin.write(`${action}\n`)
      }
    }
  }
}
