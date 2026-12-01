import { abortSignalReason } from '../../../shared/concurrency/abort-signal-reason'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { ACP_HANDLE_TRANSPORT } from '../session/acp-structured-agent-definitions'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import type { AcpOptionWrite, AcpStructuredOptions } from './acp-structured-options'

export type AcpOptionWriteBound = {
  agent: string
  timeoutMs: number
  signal?: AbortSignal
  onUncertain?: (error: Error) => void
}

function rejectInvalidOption(
  dialect: AcpStructuredOptions['dialect'],
  key: string,
  value: string
): void {
  const reason = dialect.invalidOptionValue?.(key, value)
  if (reason) {
    throw withProviderDiagnostic(
      new AgentSessionOptionRejectedError(reason),
      providerDiagnostic(reason, 'person')
    )
  }
}

function assertValidWrittenConfig(
  options: AcpStructuredOptions,
  key: string,
  configId: string,
  configOptions: readonly SessionConfigOption[] | null | undefined
): void {
  if (!configOptions || !options.dialect.invalidOptionValue) {
    return
  }
  const check = (k: string, match: (o: SessionConfigOption) => boolean) => {
    const opt = configOptions.find((o) => o.type === 'select' && match(o))
    if (opt?.type === 'select') {
      rejectInvalidOption(options.dialect, k, opt.currentValue)
    }
  }
  try {
    check(key, (o) => o.id === configId)
    // An effort switch on agy re-applies the combined model variant, so check model too.
    if (key === 'effort') {
      check('model', (o) => o.category === 'model' || o.id === 'model')
    }
  } catch (error) {
    if (key === 'effort') {
      options.invalidateInput('model')
    }
    throw error
  }
}

/** Applies a session option, skipping redundant config writes the agent already reports. */
export async function applyAcpSessionOption(
  session: {
    spec: { agent: string }
    connection: Pick<AcpStructuredConnection, 'setConfigOption' | 'setModel'>
    options: AcpStructuredOptions
    syncResumeCursor?: () => void
  },
  input: { key: string; value: string },
  bound: AcpOptionWriteBound
): Promise<Readonly<Record<string, string>>> {
  const write = session.options.write(input.key, input.value)
  if (!write) {
    throw new AgentSessionOptionRejectedError(
      `${session.spec.agent} offers no session option named ${input.key}`
    )
  }
  if (!session.options.adoptSatisfiedWrite(input.key, input.value, write)) {
    session.options.notePick(input.key)
    await writeAcpSessionOption(session.connection, session.options, write, {
      ...bound,
      key: input.key,
      value: input.value
    })
  }
  if (input.key === 'model' || input.key === 'effort') {
    session.syncResumeCursor?.()
  }
  return session.options.reported()
}

/** Serializes mid-session `resumeCursor` updates; monotonic revision guards rollback on failure. */
export function syncAcpResumeCursor(
  session: Pick<
    AcpStructuredChild,
    | 'sessionId'
    | 'fence'
    | 'spec'
    | 'options'
    | 'lane'
    | 'resumeCursor'
    | 'persistedResumeCursor'
    | 'resumeCursorWriteRevision'
    | 'resumeCursorWrite'
  >,
  deps: Pick<AcpStructuredSessionAdapterDeps, 'persistResumePoint' | 'logger'>
): void {
  const persist = deps.persistResumePoint
  const withModel = session.spec.conversationBackend?.withModel
  const nativeId = session.lane?.translator.providerSessionId
  if (!persist || !withModel || !nativeId) {
    return
  }
  const nextCursor = withModel(session.resumeCursor, session.options.concreteModelId())
  if (!nextCursor) {
    return
  }
  const revision = (session.resumeCursorWriteRevision ?? 0) + 1
  session.resumeCursorWriteRevision = revision
  session.resumeCursor = nextCursor
  const previous = session.resumeCursorWrite ?? Promise.resolve()
  const task = previous
    .then(async () => {
      await persist({
        sessionId: session.sessionId,
        fence: session.fence,
        handle: {
          transport: ACP_HANDLE_TRANSPORT,
          agent: session.spec.agent,
          nativeId,
          resumeCursor: nextCursor
        }
      })
      session.persistedResumeCursor = nextCursor
    })
    .catch((error: unknown) => {
      if (session.resumeCursorWriteRevision === revision) {
        session.resumeCursor = session.persistedResumeCursor
      }
      deps.logger?.warn('ACP resume cursor update was not persisted', {
        scope: 'acp-resume-cursor',
        sessionId: session.sessionId,
        error
      })
    })
    .finally(() => {
      if (session.resumeCursorWrite === task) {
        session.resumeCursorWrite = undefined
      }
    })
  session.resumeCursorWrite = task
}

/** A native setter carries its own call deadline, so an unanswered one fails only its send. */
export async function writeAcpSessionOption(
  connection: Pick<AcpStructuredConnection, 'setConfigOption' | 'setModel'>,
  options: AcpStructuredOptions,
  write: AcpOptionWrite,
  { onUncertain: _retire, ...bound }: AcpOptionWriteBound & { key: string; value: string }
): Promise<void> {
  const { timeoutMs } = bound
  rejectInvalidOption(
    options.dialect,
    bound.key,
    write.method === 'config' ? write.value : write.modelId
  )
  return boundAcpOptionWrite(options, bound, () =>
    write.method === 'config'
      ? connection
          .setConfigOption(write.configId, write.value, undefined, undefined, timeoutMs)
          .then((result) => () => {
            assertValidWrittenConfig(options, bound.key, write.configId, result.configOptions)
            options.adoptConfigOptions(result.configOptions)
          })
      : connection
          .setModel(write.modelId, undefined, timeoutMs)
          .then(() => () => options.adoptModel(write.modelId))
  )
}

/** Only the current, still-awaited write may establish reusable option proof. */
export function boundAcpOptionWrite(
  options: AcpStructuredOptions,
  bound: AcpOptionWriteBound & { key: string; value: string },
  /** Resolves to the proof's adoption; a returned model marks selector proof. */
  send: () => Promise<() => string | void>
): Promise<void> {
  const { agent, timeoutMs, signal } = bound
  if (signal?.aborted) {
    return Promise.reject(abortSignalReason(signal))
  }
  const revision = ++options.writeRevision
  options.invalidateInput(bound.key)
  options.writing += 1
  let failed = false
  let native: Promise<() => string | void> | null = null
  let completed = false
  // A withdrawn control may still land, so this one is sent only after it settles.
  const applied = options
    .whenControlsSettle()
    .then(() => {
      if (failed) {
        throw new Error(`${agent} option write was withdrawn before it was sent`)
      }
      native = send()
      // Orca's own write stays in flight until the agent answers, so its echo is not drift.
      const released = (): void => {
        options.writing -= 1
      }
      native.then(released, released)
      return native
    })
    .then((apply) => {
      completed = true
      if (options.writeRevision !== revision) {
        throw new Error(`${agent} option write was superseded`)
      }
      const resolved = apply()
      options.adoptOwnWrite(bound.key, bound.value, resolved ?? undefined)
    })
  void applied.catch(() => {
    completed = true
  })
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const fail = (error: Error): void => {
      if (settled) {
        return
      }
      if (options.writeRevision === revision) {
        options.writeRevision += 1
      }
      failed = true
      settle()
      if (native === null) {
        options.writing -= 1
      } else if (!completed) {
        // A local deadline/abort cannot cancel an already-sent native control.
        options.holdUntilSettled(native, bound.key)
        bound.onUncertain?.(error)
      }
      reject(error)
    }
    const onAbort = (): void => {
      if (signal) {
        fail(abortSignalReason(signal))
      }
    }
    const timer = setTimeout(
      () => fail(new Error(`${agent} did not answer an option write within ${timeoutMs}ms`)),
      timeoutMs
    )
    const settle = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    applied.then(() => {
      settle()
      resolve()
    }, fail)
  })
}

/** A prompt waits for withdrawn controls, each bounded by its call deadline, or for its own abort. */
export async function acpControlsSettled(
  session: { options: AcpStructuredOptions },
  signal?: AbortSignal
): Promise<void> {
  if (!signal) {
    return session.options.whenControlsSettle()
  }
  signal.throwIfAborted()
  let onAbort = (): void => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortSignalReason(signal))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    await Promise.race([session.options.whenControlsSettle(), aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
