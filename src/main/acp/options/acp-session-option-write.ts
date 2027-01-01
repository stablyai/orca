import { isAgentSessionInteractionMode } from '#shared/agent-session/options/permissions/agent-session-interaction-mode'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { acpSelectByCategory } from './acp-select-choices'
import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import {
  AgentSessionOptionNeedsConsentError,
  AgentSessionOptionRejectedError
} from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { ACP_SESSION_BUSY_BACKOFFS_MS, retryAcpRequest } from '../protocol/acp-request-retry'
import { AcpAgentError, isAcpSessionBusyError } from '../transport/acp-errors'
import { acpWireValue } from './acp-model-menu'
import { takeAgentDefaultModelConsent } from '../../native-chat/agent-session-wire/options/agent-default-model-consents'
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

function confirmWrittenModel(
  current: SessionConfigOption['currentValue'] | undefined,
  value: string
): void {
  if (current !== value) {
    const detail = `the chat's model could not be confirmed as ${value}. Pick another model and try again`
    throw withProviderDiagnostic(
      new AgentSessionOptionRejectedError(detail),
      providerDiagnostic(detail, 'person')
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

function sessionModeId(options: AcpStructuredOptions, value: string): string | undefined {
  const id = isAgentSessionInteractionMode(value)
    ? options.dialect.interactionModes?.[value]
    : undefined
  return id && options.modes?.availableModes.some((mode) => mode.id === id) ? id : undefined
}

/** A withdrawn prompt can leave a mode pending. A plain prompt keeps the last reported mode. */
export function withReportedAcpMode(
  options: AcpStructuredOptions,
  requested: AgentSessionExecutionOptions | undefined
): AgentSessionExecutionOptions | undefined {
  const selected = options.appliedInput.get('interactionMode')
  if (!options.modes || !selected || requested?.interactionMode) {
    return requested
  }
  const { currentModeId } = options.modes
  const interactionMode = (['default', 'plan'] as const).find(
    (mode) => mode !== selected && sessionModeId(options, mode) === currentModeId
  )
  return interactionMode ? { ...requested, interactionMode } : requested
}

/** A fresh prompt runs in the mode set before it, which the agent may report only later. */
export function adoptSentAcpMode(options: AcpStructuredOptions): void {
  const id = sessionModeId(options, options.appliedInput.get('interactionMode') ?? '')
  if (id) {
    options.adoptCurrentMode(id)
  }
}

/** Unrunnable Plan is refused, unrunnable Build skipped. Only a confirmed write proves the mode. */
export function needsAcpInteractionMode(options: AcpStructuredOptions, value: string): boolean {
  const selected = options.appliedInput.get('interactionMode')
  if (options.modes) {
    const id = sessionModeId(options, value)
    return id ? selected !== value || options.modes.currentModeId !== id : value === 'plan'
  }
  const write = options.write('interactionMode', value)
  return write?.method === 'config'
    ? selected !== value ||
        acpSelectByCategory(options.configOptions, 'mode')?.currentValue !== write.value
    : value === 'plan'
}

/** Spends the person's agreement even when no write follows, so it can't cover a later one. */
function assertAgentDefaultAgreed(
  { sessionId, options }: { sessionId?: string; options: AcpStructuredOptions },
  { value }: { value: string },
  write: AcpOptionWrite,
  satisfied: boolean
): void {
  const { modelValues } = options.dialect
  const option = acpSelectByCategory(options.configOptions, 'model')
  if (!modelValues || !option || write.method !== 'config' || write.configId !== option.id) {
    return
  }
  const agreed = sessionId !== undefined && takeAgentDefaultModelConsent(sessionId, value)
  if (!satisfied && !agreed && modelValues.savesDefault(write.value, option)) {
    const detail = `${value} needs your confirmation: the agent would also save it as the default for new chats and terminals. Choose it in this chat's model menu, then send again`
    throw withProviderDiagnostic(
      new AgentSessionOptionNeedsConsentError(detail),
      providerDiagnostic(detail, 'person')
    )
  }
}
/** Applies a session option, skipping redundant config writes the agent already reports. */
export async function applyAcpSessionOption(
  session: {
    sessionId?: string
    spec: { agent: string }
    connection: Pick<AcpStructuredConnection, 'setConfigOption' | 'setModel' | 'setMode'>
    options: AcpStructuredOptions
    syncResumeCursor?: () => void
  },
  input: { key: string; value: string },
  bound: AcpOptionWriteBound,
  onModelSwitched?: () => void
): Promise<Readonly<Record<string, string>>> {
  const modeId = input.key === 'interactionMode' && sessionModeId(session.options, input.value)
  const { setMode } = session.connection
  if (modeId && setMode) {
    await boundAcpOptionWrite(session.options, { ...bound, ...input }, async () => {
      await setMode(modeId, undefined, bound.timeoutMs)
      // Some agents commit the transition only on the next prompt. Wait for current_mode_update.
      return () => session.options.notePick(input.key)
    })
    return session.options.reported()
  }
  const write = session.options.write(input.key, input.value)
  if (!write) {
    throw new AgentSessionOptionRejectedError(
      `${session.spec.agent} offers no session option named ${input.key}`
    )
  }
  const satisfied = session.options.adoptSatisfiedWrite(input.key, input.value, write)
  assertAgentDefaultAgreed(session, input, write, satisfied)
  if (!satisfied) {
    session.options.notePick(input.key)
    try {
      await writeAcpSessionOption(session.connection, session.options, write, {
        ...bound,
        key: input.key,
        value: input.value
      })
    } catch (error) {
      // A reply from GJC rejecting the config value is not an unsettled transport failure.
      if (
        session.spec.agent === 'gajae-code' &&
        input.key === 'model' &&
        error instanceof AcpAgentError &&
        error.code === -32602
      ) {
        throw new AgentSessionOptionRejectedError(error, 'optionRejected', undefined, input.key)
      }
      throw error
    }
  }
  const answering = session.options.answering
  if (
    (input.key === 'model' && (!satisfied || answering)) ||
    (answering && session.options.currentModel() !== answering.model)
  ) {
    onModelSwitched?.()
  }
  if (input.key === 'model' || input.key === 'effort') {
    session.syncResumeCursor?.()
  }
  return session.options.reported()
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
  // GJC's definitive -32602 leaves the previous configuration running; transport faults stay uncertain.
  const restoreState =
    bound.key === 'model' && bound.agent === 'gajae-code'
      ? options.captureInputInvalidation(bound.key)
      : undefined
  try {
    return await boundAcpOptionWrite(options, bound, (onWire, operation) => {
      const send = () => {
        if (write.method === 'config') {
          const apply = (result: { configOptions?: SessionConfigOption[] | null }) => () => {
            assertValidWrittenConfig(options, bound.key, write.configId, result.configOptions)
            options.adoptConfigOptions(result.configOptions)
            if (bound.key === 'model') {
              if (options.dialect.modelValues) {
                confirmWrittenModel(options.currentModel(), write.value)
              }
              if (options.dialect.requiresModelWrite) {
                const opt = result.configOptions?.find(
                  (o) => o.type === 'select' && o.id === write.configId
                )
                confirmWrittenModel(opt?.currentValue, write.value)
              }
            }
          }
          return connection
            .setConfigOption(
              write.configId,
              acpWireValue(options, write),
              undefined,
              onWire ? (result) => onWire(apply(result)) : undefined,
              timeoutMs
            )
            .then(apply)
        }
        const apply = () => options.adoptModel(write.modelId)
        return connection
          .setModel(write.modelId, undefined, timeoutMs, onWire ? () => onWire(apply) : undefined)
          .then(() => apply)
      }
      return retryAcpRequest(send, operation, isAcpSessionBusyError, ACP_SESSION_BUSY_BACKOFFS_MS)
    })
  } catch (error) {
    if (restoreState && error instanceof AcpAgentError && error.code === -32602) {
      options.restoreInputInvalidation(bound.key, restoreState)
    }
    throw error
  }
}

/** Only the current, still-awaited write may establish reusable option proof. */
export function boundAcpOptionWrite(
  options: AcpStructuredOptions,
  bound: AcpOptionWriteBound & { key: string; value: string },
  /** Resolves to the proof's adoption; a returned model marks selector proof. */
  send: (
    onWire: ((apply: () => string | void) => void) | undefined,
    operation: { signal: AbortSignal; assertCurrent: () => void }
  ) => Promise<() => string | void>
): Promise<void> {
  const { agent, timeoutMs, signal } = bound
  if (signal?.aborted) {
    return Promise.reject(abortSignalReason(signal))
  }
  const revision = ++options.writeRevision
  const attempt = new AbortController()
  const assertCurrent = (): void => {
    if (options.writeRevision !== revision) {
      throw new Error(`${agent} option write was superseded`)
    }
  }
  options.invalidateInput(bound.key)
  options.writing += 1
  let failed = false
  let native: Promise<() => string | void> | null = null
  let completed = false
  let released = false
  let committed = false
  const releaseWriting = (): void => {
    if (!released) {
      released = true
      options.writing -= 1
    }
  }
  // Committing in wire order prevents a later microtask from overwriting a batched session/update.
  const commit = (apply: () => string | void): void => {
    if (committed) {
      return
    }
    committed = true
    completed = true
    releaseWriting()
    assertCurrent()
    const resolved = apply()
    options.adoptOwnWrite(bound.key, bound.value, resolved ?? undefined)
  }
  // A withdrawn control may still land, so this one is sent only after it settles.
  const applied = options
    .whenControlsSettle()
    .then(() => {
      if (failed) {
        throw new Error(`${agent} option write was withdrawn before it was sent`)
      }
      native = send(commit, { signal: attempt.signal, assertCurrent })
      // Orca's own write stays in flight until the agent answers, so its echo is not drift.
      native.then(releaseWriting, releaseWriting)
      return native
    })
    .then((apply) => {
      commit(apply)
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
      attempt.abort(error)
      settle()
      if (native === null) {
        releaseWriting()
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
