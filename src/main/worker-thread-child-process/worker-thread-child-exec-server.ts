import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createOutputSink } from '@orca/process-host/bounded-output-sink'
import type { NativeExecutableSelection } from '@orca/process-host/native-executable-resolution'
import { createPosixGroupTermination } from '@orca/process-host/posix-group-termination'
import { forceTerminateProcessTree } from '@orca/process-host/process-tree-termination'
import { spawnProcess } from '@orca/process-host'
import { endSubprocessStdin } from '../../shared/process-streams/subprocess-stdin-write'
import {
  nonInteractiveGitEnv,
  untranslatedGitOutputEnv
} from '../git/command-runner/git-environment/git-process-env'
import type {
  WorkerChildEnvPreset,
  WorkerThreadChildErrorPayload,
  WorkerThreadChildEvent,
  WorkerThreadExecResult,
  WorkerThreadExecSpec
} from './worker-thread-child-process-protocol'

export type WorkerExecPort = {
  postMessage(event: WorkerThreadChildEvent, transferList?: ArrayBuffer[]): void
}

export function toWorkerChildErrorPayload(error: unknown): WorkerThreadChildErrorPayload {
  if (!(error instanceof Error)) {
    return { message: String(error) }
  }
  const { code, errno, syscall, path }: NodeJS.ErrnoException = error
  return {
    message: error.message,
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof errno === 'number' ? { errno } : {}),
    ...(typeof syscall === 'string' ? { syscall } : {}),
    ...(typeof path === 'string' ? { path } : {})
  }
}

function buildEnvPreset(
  preset: WorkerChildEnvPreset,
  baseEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  switch (preset) {
    case 'non-interactive-git':
      return nonInteractiveGitEnv(baseEnv)
    case 'untranslated-git':
      return untranslatedGitOutputEnv(baseEnv)
    case 'non-interactive-gh':
      return {
        ...baseEnv,
        GH_PROMPT_DISABLED: baseEnv.GH_PROMPT_DISABLED ?? '1',
        GH_TELEMETRY: baseEnv.GH_TELEMETRY ?? 'false'
      }
  }
}

export class WorkerChildEnvCache {
  private baseEnv: NodeJS.ProcessEnv = { ...process.env }
  private presets: Partial<Record<WorkerChildEnvPreset, NodeJS.ProcessEnv>> = {}

  sync(env: Record<string, string | undefined>): void {
    this.baseEnv = env
    this.presets = {}
  }

  resolve(spec: {
    env?: Record<string, string | undefined>
    envPreset?: WorkerChildEnvPreset
  }): Record<string, string | undefined> {
    if (spec.env !== undefined) {
      return spec.env
    }
    if (spec.envPreset) {
      return (this.presets[spec.envPreset] ??= buildEnvPreset(spec.envPreset, this.baseEnv))
    }
    return this.baseEnv
  }
}

export function emptyExecOutput(encoding: 'buffer' | BufferEncoding): string | Uint8Array {
  return encoding === 'buffer' ? new Uint8Array(0) : ''
}

export function normalizeExecEncoding(
  encoding: 'buffer' | BufferEncoding
): 'buffer' | BufferEncoding {
  return encoding.toLowerCase() === 'utf-8' ? 'utf8' : encoding
}

export function postWorkerExecResult(
  port: WorkerExecPort,
  id: number,
  result: WorkerThreadExecResult
): void {
  const transfer: ArrayBuffer[] = []
  if (
    result.stdout instanceof Uint8Array &&
    result.stdout.byteLength > 0 &&
    result.stdout.buffer instanceof ArrayBuffer
  ) {
    transfer.push(result.stdout.buffer)
  }
  if (
    result.stderr instanceof Uint8Array &&
    result.stderr.byteLength > 0 &&
    result.stderr.buffer instanceof ArrayBuffer
  ) {
    transfer.push(result.stderr.buffer)
  }
  if (transfer.length > 0) {
    port.postMessage({ type: 'exec-result', id, result }, transfer)
  } else {
    port.postMessage({ type: 'exec-result', id, result })
  }
}

export function runBufferedChildExec(
  port: WorkerExecPort,
  execs: Map<number, { cancel: () => void }>,
  id: number,
  spec: WorkerThreadExecSpec,
  env: Record<string, string | undefined>,
  selection: NativeExecutableSelection | undefined,
  toErrorPayload: (error: unknown) => WorkerThreadChildErrorPayload
): void {
  const encoding = normalizeExecEncoding(spec.encoding)
  const ownedPosixGroup =
    process.platform !== 'win32' &&
    (spec.ownedPosixGroup === true || spec.terminationBarrier === true)
  let child: ChildProcessWithoutNullStreams
  try {
    child = spawnProcess(
      {
        program: spec.program,
        args: spec.args,
        cwd: spec.cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(ownedPosixGroup ? { terminationBarrier: true as const } : {})
      },
      selection
    )
  } catch (error) {
    postWorkerExecResult(port, id, {
      stdout: emptyExecOutput(encoding),
      stderr: emptyExecOutput(encoding),
      code: null,
      signal: null,
      timedOut: false,
      outputTruncated: false,
      error: toErrorPayload(error)
    })
    return
  }

  const stdoutSink = createOutputSink(spec.maxBuffer)
  const stderrSink = createOutputSink(spec.maxBuffer)
  let settled = false
  let stopping = false
  let groupTerminated = false
  let retainedSent = false
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null

  const clearDeadline = (): void => {
    if (timeoutTimer) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }
  }

  const encode = (bytes: Buffer): string | Uint8Array =>
    encoding === 'buffer' ? new Uint8Array(bytes) : bytes.toString(encoding)

  const settle = (fields: {
    code: number | null
    signal: NodeJS.Signals | null
    timedOut: boolean
    outputTruncated: boolean
    aborted?: boolean
    error?: WorkerThreadChildErrorPayload
    retainedGroup?: boolean
  }): void => {
    if (settled) {
      return
    }
    settled = true
    clearDeadline()
    postWorkerExecResult(port, id, {
      stdout: encode(stdoutSink.buffer()),
      stderr: encode(stderrSink.buffer()),
      ...fields
    })
  }

  const finishRetainedGroup = (): void => {
    if (groupTerminated) {
      return
    }
    groupTerminated = true
    if (retainedSent) {
      execs.delete(id)
      port.postMessage({ type: 'exec-terminated', id })
    }
  }

  const group = ownedPosixGroup
    ? createPosixGroupTermination(child, finishRetainedGroup)
    : undefined

  const stopExec = (reason: 'timeout' | 'abort' | 'overflow'): void => {
    if (settled || stopping) {
      return
    }
    stopping = true
    clearDeadline()
    if (group) {
      retainedSent = !groupTerminated
      if (!retainedSent) {
        execs.delete(id)
      }
      void group.stop().finally(finishRetainedGroup)
      settle({
        code: child.exitCode,
        signal: child.signalCode,
        timedOut: reason === 'timeout',
        outputTruncated: reason === 'overflow',
        ...(reason === 'abort' ? { aborted: true } : {}),
        ...(retainedSent ? { retainedGroup: true } : {})
      })
      return
    }
    void forceTerminateProcessTree(child)
      .catch(() => false)
      .finally(() => {
        execs.delete(id)
        settle({
          code: child.exitCode,
          signal: child.signalCode,
          timedOut: reason === 'timeout',
          outputTruncated: reason === 'overflow',
          ...(reason === 'abort' ? { aborted: true } : {})
        })
      })
  }

  execs.set(id, { cancel: () => stopExec('abort') })

  if (spec.timeoutMs && spec.timeoutMs > 0) {
    timeoutTimer = setTimeout(() => stopExec('timeout'), spec.timeoutMs)
  }

  const collect = (sink: typeof stdoutSink, chunk: Buffer): void => {
    if (settled || stopping) {
      return
    }
    sink.write(chunk)
    if (sink.truncated()) {
      stopExec('overflow')
    }
  }
  child.stdout?.on('data', (chunk: Buffer) => collect(stdoutSink, chunk))
  child.stderr?.on('data', (chunk: Buffer) => collect(stderrSink, chunk))
  child.stdout?.on('error', () => {})
  child.stderr?.on('error', () => {})
  child.on('error', (error: NodeJS.ErrnoException) => {
    if (settled || error.syscall === 'write') {
      return
    }
    execs.delete(id)
    settle({
      code: child.exitCode,
      signal: child.signalCode,
      timedOut: false,
      outputTruncated: false,
      error: toErrorPayload(error)
    })
  })
  child.once('close', (code, signal) => {
    clearDeadline()
    if (stopping) {
      group?.close()
      return
    }
    execs.delete(id)
    settle({
      code,
      signal,
      timedOut: false,
      outputTruncated: false
    })
  })
  if (spec.stdin instanceof Uint8Array) {
    child.stdin?.on('error', () => {})
    if (spec.stdin.byteLength > 0) {
      child.stdin?.write(spec.stdin)
    }
    child.stdin?.end()
  } else {
    endSubprocessStdin(child.stdin, spec.stdin ?? '')
  }
}
