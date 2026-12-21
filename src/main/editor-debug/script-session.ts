import { spawnProcess } from '@orca/process-host'
import {
  snapshotWindowsProcessTree,
  verifyWindowsProcessTreeGone,
  type WindowsProcessTreeSnapshot
} from '../windows/windows-process-tree-identity'
import {
  childProcessHasExited,
  forceTerminateProcessTree
} from '@orca/process-host/process-tree-termination'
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
import { Duplex } from 'node:stream'
import { nodeInspectorFlags } from './node-inspector'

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
      ? nodeInspectorFlags(breakpoints)
      : ['-I', '-u', '-c', pythonBridge]
  const child = spawnProcess({
    program: runtime,
    cwd,
    stdio: debug && node ? ['pipe', 'pipe', 'pipe', 'pipe'] : 'pipe',
    env: { ...process.env, ...env },
    detached: process.platform !== 'win32',
    args: [...flags, file, ...(debug && !node ? [JSON.stringify(breakpoints)] : []), ...args]
  })
  const channel = child.stdio[3]
  const inspector = channel instanceof Duplex ? channel : null
  let termination: Promise<void> | undefined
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
  let tree: WindowsProcessTreeSnapshot | null | undefined
  async function terminate(): Promise<boolean> {
    if (process.platform !== 'win32' || !child.pid) {
      return forceTerminateProcessTree(child)
    }
    // Capture identities before the first kill can orphan descendants or release the root PID.
    if (tree === undefined && !childProcessHasExited(child)) {
      tree = await snapshotWindowsProcessTree(child.pid)
    }
    if (await forceTerminateProcessTree(child)) {
      return true
    }
    return (
      !!tree &&
      childProcessHasExited(child) &&
      (await verifyWindowsProcessTreeGone(tree, true)) === 'exited'
    )
  }
  function stop(): Promise<void> {
    stopped = true
    termination ??= terminate()
      .then((confirmed) => {
        if (!confirmed) {
          throw new Error('Could not confirm that the script process tree stopped. Retry Stop.')
        }
      })
      .catch((error) => {
        termination = undefined
        throw error
      })
    return termination
  }
  function fail(error: Error) {
    if (stopped) {
      return
    }
    output(error.message)
    void stop().then(
      () => emit({ type: 'exit', code: null }),
      (reason) => emit({ type: 'output', text: String(reason) })
    )
  }
  function pause(data: ScriptPause) {
    if (!stopped) {
      paused = true
      emit({ type: 'pause', data })
    }
  }
  child.once('error', fail)
  child.once('close', (code) => {
    // An exiting root is not proof that a pending tree termination succeeded.
    if (!stopped) {
      stopped = true
      emit({ type: 'exit', code })
    }
  })
  for (const stream of [child.stdin, child.stdout, child.stderr, inspector]) {
    stream?.on('error', fail)
  }
  child.stderr.setEncoding('utf8').on('data', output)
  child.stdout.setEncoding('utf8')
  if (!debug || node) {
    child.stdin.end()
    child.stdout.on('data', output)
  }
  if (debug) {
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
    const events = inspector ?? child.stdout
    events.setEncoding('utf8').on('data', (text: string) => parser.feed(text))
  }
  return {
    stop,
    step(action: DebugStep) {
      if (!paused || stopped) {
        return
      }
      paused = false
      const control = inspector ?? child.stdin
      control.write(`${action}\n`)
    }
  }
}
