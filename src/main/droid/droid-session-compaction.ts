import { StringDecoder } from 'node:string_decoder'
import { leadingJsonProperties } from '#shared/json-stream/json-rpc-record-prefix'
import { createIncrementalNdjsonFramer } from '#shared/json-stream/main-process-ndjson-framer'
import { redactString, redactTextTail } from '#shared/observability/redactor'
import { errorMessage } from '#shared/errors/error-message'
import type { AcpSessionCompactionRun } from '../acp/launch/acp-launch-contract'
import { AcpCompactionExitUnprovenError } from '../acp/transport/acp-errors'
import {
  STDERR_TAIL_MAX_CHARS,
  spawnManagedProviderProcess,
  type ManagedProviderProcess
} from '../provider-process/managed-provider-process'
import {
  awaitProviderChildSpawn,
  detachInheritedReadable,
  ignoreProviderTransportError
} from '../provider-process/provider-child'
import type { ProviderProcessCloseResult } from '../provider-process/provider-process-close'
import { providerStderrDetail } from '../provider-process/provider-stderr-tail'
import { isRecord } from '#shared/validation/record'

// Droid's ACP has no compaction; its stream-jsonrpc mode compacts a saved session, and the live ACP
// process reads the compacted history on its next turn.
const DROID_COMPACTION_TIMEOUT_MS = 10 * 60_000
// Compact/error responses are tiny; capping full-line parsing avoids JSON.parse of multi-MiB load_session payloads on main.
const DROID_COMPACTION_MAX_LINE_BYTES = 256 * 1024

type DroidRpcStep = { write: string } | { done: { removedCount?: number } } | { failed: string }

/** Loads the session, then compacts it only once the load has answered; Droid drops a compaction
 *  that arrives before its session is loaded. */
export class DroidCompactionExchange {
  private phase: 'loading' | 'compacting' | 'done' = 'loading'

  constructor(private readonly sessionId: string) {}

  open(): string {
    return droidRequest('load', 'droid.load_session', { sessionId: this.sessionId })
  }

  /** Undefined: the message does not answer the current request. */
  readMessage(message: unknown): DroidRpcStep | undefined {
    if (!isRecord(message) || message.type !== 'response') {
      return undefined
    }
    const failure = rpcFailureMessage(message.error)
    if (this.phase === 'loading' && message.id === 'load') {
      if (failure !== null) {
        this.phase = 'done'
        return { failed: `Droid could not open this chat to compact it: ${failure}` }
      }
      this.phase = 'compacting'
      return { write: droidRequest('compact', 'droid.compact_session', {}) }
    }
    if (this.phase !== 'compacting' || message.id !== 'compact') {
      return undefined
    }
    this.phase = 'done'
    if (failure !== null) {
      return { failed: `Droid could not compact this chat: ${failure}` }
    }
    const result = isRecord(message.result) ? message.result : {}
    if (typeof result.newSessionId === 'string' && result.newSessionId !== this.sessionId) {
      return { failed: 'Droid moved the compacted chat to another session' }
    }
    return {
      done: typeof result.removedCount === 'number' ? { removedCount: result.removedCount } : {}
    }
  }

  /** Handles an oversized stdout line without buffering it in memory. */
  readOversizedLine(prefix: string): DroidRpcStep | undefined {
    const properties = leadingJsonProperties(prefix, { stopAtContainer: true })
    const type = properties.find((property) => property.key === 'type')?.value
    if (type === 'notification') {
      return undefined
    }
    if (this.phase === 'loading' && type === 'response') {
      const id = properties.find((property) => property.key === 'id')?.value
      const hasResult = properties.some((property) => property.key === 'result')
      const hasError = properties.some((property) => property.key === 'error')
      if (id === 'load' && hasResult && !hasError) {
        this.phase = 'compacting'
        return { write: droidRequest('compact', 'droid.compact_session', {}) }
      }
    }
    this.phase = 'done'
    return { failed: 'Droid returned a response too large to read while compacting' }
  }
}

export async function compactDroidSession(run: AcpSessionCompactionRun): Promise<void> {
  run.signal.throwIfAborted()
  const exchange = new DroidCompactionExchange(run.sessionId)
  const managed = spawnManagedProviderProcess(
    {
      command: run.launch.command,
      args: [
        ...run.launch.prefixArgs,
        'exec',
        '--input-format',
        'stream-jsonrpc',
        '--output-format',
        'stream-jsonrpc',
        '--cwd',
        run.cwd
      ],
      cwd: run.cwd,
      env: run.launch.env,
      envToDelete: run.launch.envToDelete
    },
    { site: 'droid-session-compaction', acceptClose: isRootExited }
  )
  const { child } = managed
  const decoder = new StringDecoder('utf8')
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort = (): void => {}
  let onData: (chunk: Buffer | string) => void = () => {}
  let onEnd = (): void => {}
  let onChildError: (error: Error) => void = () => {}
  let onChildClose: (code: number | null) => void = () => {}
  let framer: ReturnType<typeof createIncrementalNdjsonFramer> | undefined
  let outcome: { failed: unknown } | null = null
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (fn: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        fn()
      }
      const fail = (message: string): void => settle(() => reject(new Error(message)))
      const write = (payload: string): void => {
        try {
          child.stdin.write(payload)
        } catch (error) {
          fail(`Droid compaction request could not be sent: ${errorMessage(error)}`)
        }
      }
      const handleStep = (step: DroidRpcStep | undefined): void => {
        if (!step || settled) {
          return
        }
        if ('write' in step) {
          write(step.write)
        } else if ('failed' in step) {
          fail(step.failed)
        } else {
          settle(resolve)
        }
      }
      framer = createIncrementalNdjsonFramer(
        (record) => handleStep(exchange.readMessage(record)),
        (rejected) => {
          if (rejected.kind === 'line-too-long') {
            handleStep(exchange.readOversizedLine(rejected.prefix))
          }
        },
        { maxLineBytes: DROID_COMPACTION_MAX_LINE_BYTES }
      )
      onAbort = () => settle(() => reject(run.signal.reason))
      run.signal.addEventListener('abort', onAbort, { once: true })
      const armTimer = (): void => {
        if (settled || timer !== undefined) {
          return
        }
        timer = setTimeout(
          () => fail('Droid did not finish compacting this chat'),
          DROID_COMPACTION_TIMEOUT_MS
        )
      }
      if (child.pid === undefined && child.ready) {
        void awaitProviderChildSpawn(child).then(armTimer)
      } else {
        armTimer()
      }
      child.stdin.on('error', ignoreProviderTransportError)
      child.stdout.on('error', ignoreProviderTransportError)
      child.stderr.on('error', ignoreProviderTransportError)
      onChildError = (error: Error) => fail(`Droid could not start: ${error.message}`)
      onChildClose = (code: number | null) => {
        const detail = redactedStderrDetail(managed)
        fail(`Droid exited ${code ?? 'by signal'} while compacting${detail ? `: ${detail}` : ''}`)
      }
      onData = (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk)
        if (text) {
          framer?.feed(text)
        }
      }
      onEnd = () => {
        const tail = decoder.end()
        if (tail) {
          framer?.feed(tail)
        }
        const remaining = framer?.takeTail() ?? ''
        if (remaining.trim()) {
          try {
            handleStep(exchange.readMessage(JSON.parse(remaining)))
          } catch {
            // Ignore trailing non-JSON output on EOF.
          }
        }
      }
      child.on('error', onChildError)
      child.on('close', onChildClose)
      child.stdout.on('data', onData)
      child.stdout.on('end', onEnd)
      write(exchange.open())
    })
  } catch (failed) {
    outcome = { failed }
  }
  clearTimeout(timer)
  run.signal.removeEventListener('abort', onAbort)
  child.stdout.off('data', onData)
  child.stdout.off('end', onEnd)
  // Keep draining stdout unref'd without owner listeners so surviving descendants cannot block exit.
  detachInheritedReadable(child.stdout)
  child.detachInheritedStream?.('stdout')
  child.off('error', onChildError)
  child.off('close', onChildClose)
  managed.detachStderr?.()
  framer?.reset()
  const closeHelper = async (): Promise<boolean> =>
    isRootExited(await managed.close().catch((error: unknown) => error))
  const closed = await managed.close().catch((error: unknown) => error)
  // The live ACP process reads this session next; a helper that may still write it must not pass silently.
  if (!isRootExited(closed)) {
    throw new AcpCompactionExitUnprovenError('Droid compaction helper did not exit', {
      cause: outcome?.failed ?? closed,
      retryClose: closeHelper
    })
  }
  if (outcome) {
    throw outcome.failed
  }
}

function isRootExited(value: unknown): value is ProviderProcessCloseResult {
  return isRecord(value) && value.root === 'exited'
}

function redactedStderrDetail(managed: ManagedProviderProcess): string {
  const tail = managed.stderrTail()
  if (!tail) {
    return ''
  }
  const redacted = (
    tail.length < STDERR_TAIL_MAX_CHARS ? redactString(tail) : redactTextTail(tail)
  ).trim()
  return providerStderrDetail(redacted)
}

function rpcFailureMessage(error: unknown): string | null {
  if (error === undefined || error === null) {
    return null
  }
  if (isRecord(error) && typeof error.message === 'string' && error.message.trim()) {
    return redactString(error.message.trim())
  }
  if (typeof error === 'string' && error.trim()) {
    return redactString(error.trim())
  }
  return 'failed'
}

function droidRequest(id: string, method: string, params: Record<string, unknown>): string {
  return `${JSON.stringify({
    jsonrpc: '2.0',
    factoryApiVersion: '1.0.0',
    factoryProtocolVersion: '1.365.0',
    type: 'request',
    id,
    method,
    params
  })}\n`
}
