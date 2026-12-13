import { createInterface } from 'node:readline'
import type { AcpSessionCompactionRun } from '../acp/launch/acp-launch-contract'
import { spawnManagedProviderProcess } from '../provider-process/managed-provider-process'
import {
  acceptProviderWriterClose,
  type ProviderProcessCloseResult
} from '../provider-process/provider-process-close'
import { providerStderrDetail } from '../provider-process/provider-stderr-tail'

// Droid's ACP has no compaction; its stream-jsonrpc mode compacts a saved session, and the live ACP
// process reads the compacted history on its next turn.
const DROID_COMPACTION_TIMEOUT_MS = 10 * 60_000

type DroidRpcStep = { write: string } | { done: { removedCount?: number } } | { failed: string }

/** Loads the session, then compacts it only once the load has answered; Droid drops a compaction
 *  that arrives before its session is loaded. */
export class DroidCompactionExchange {
  constructor(private readonly sessionId: string) {}

  open(): string {
    return droidRequest('load', 'droid.load_session', { sessionId: this.sessionId })
  }

  /** Undefined: the line does not answer either request. */
  read(line: string): DroidRpcStep | undefined {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      return undefined
    }
    if (!isRecord(message) || message.type !== 'response') {
      return undefined
    }
    const failure = isRecord(message.error) ? String(message.error.message ?? 'failed') : null
    if (message.id === 'load') {
      return failure === null
        ? { write: droidRequest('compact', 'droid.compact_session', {}) }
        : { failed: `Droid could not open this chat to compact it: ${failure}` }
    }
    if (message.id !== 'compact') {
      return undefined
    }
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
    { site: 'droid-session-compaction' }
  )
  const { child } = managed
  const lines = createInterface({ input: child.stdout })
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort = (): void => {}
  let outcome: { failed: unknown } | null = null
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = (message: string): void => reject(new Error(message))
      onAbort = () => reject(run.signal.reason)
      run.signal.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(
        () => fail('Droid did not finish compacting this chat'),
        DROID_COMPACTION_TIMEOUT_MS
      )
      child.stdin.on('error', () => {})
      child.on('error', (error: Error) => fail(`Droid could not start: ${error.message}`))
      child.on('close', (code: number | null) => {
        const detail = providerStderrDetail(managed.stderrTail())
        fail(`Droid exited ${code ?? 'by signal'} while compacting${detail ? `: ${detail}` : ''}`)
      })
      lines.on('line', (line) => {
        const step = exchange.read(line)
        if (!step) {
          return
        }
        if ('write' in step) {
          child.stdin.write(step.write)
        } else if ('failed' in step) {
          fail(step.failed)
        } else {
          resolve()
        }
      })
      child.stdin.write(exchange.open())
    })
  } catch (failed) {
    outcome = { failed }
  }
  clearTimeout(timer)
  run.signal.removeEventListener('abort', onAbort)
  lines.close()
  const closed = await managed.close().catch((error: unknown) => error)
  // The live ACP process reads this session next; a helper that may still write it must not pass silently.
  if (!isCloseResult(closed) || !acceptProviderWriterClose(closed)) {
    throw new Error('Droid compaction helper did not exit', {
      cause: outcome?.failed ?? closed
    })
  }
  if (outcome) {
    // A Stop that lands after Droid confirmed the compaction has nothing left to stop.
    run.signal.throwIfAborted()
    throw outcome.failed
  }
}

function isCloseResult(value: unknown): value is ProviderProcessCloseResult {
  return isRecord(value) && typeof value.root === 'string'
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
