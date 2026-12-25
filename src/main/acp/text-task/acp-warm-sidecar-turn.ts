import { randomUUID } from 'node:crypto'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { selectFastAntigravityModelId } from '../../../shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'

export type WarmSidecarRunInput = {
  accountHome: AgentSessionAccountHome
  prompt: string
  model?: string
  signal?: AbortSignal
  shouldExecute?: () => boolean
}

export type AcpWarmSidecarPoolOptions = {
  idleTimeoutMs?: number
  maxWorkers?: number
  requestTimeoutMs?: number
  breakerThreshold?: number
  breakerCooldownMs?: number
  now?: () => number
}

export function resolveWarmSidecarPoolOptions(
  options: AcpWarmSidecarPoolOptions = {}
): Required<AcpWarmSidecarPoolOptions> {
  return {
    idleTimeoutMs: options.idleTimeoutMs ?? 5 * 60_000,
    maxWorkers: options.maxWorkers ?? 2,
    requestTimeoutMs: options.requestTimeoutMs ?? 30_000,
    breakerThreshold: options.breakerThreshold ?? 3,
    breakerCooldownMs: options.breakerCooldownMs ?? 2 * 60_000,
    now: options.now ?? Date.now
  }
}
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { isAcpToolWork } from '../session/acp-tool-free-run'
import { acpTextTaskCompletion, acpTextTaskReply } from './acp-text-task-policy'

const MAX_OUTPUT_CHARS = 16_000

async function runProtocolCleanup(
  work: () => Promise<unknown>,
  logger: AcpStructuredSessionAdapterDeps['logger']
): Promise<boolean> {
  try {
    await waitForPromiseWithSignal(work(), AbortSignal.timeout(2_000))
    return true
  } catch (error) {
    logger?.warn('Warm sidecar protocol cleanup failed', { scope: 'acp-warm-sidecar', error })
    return false
  }
}

/** Runs one isolated, tool-free prompt suggestion turn on a warm ACP connection. */
export async function executeWarmSidecarTurn(input: {
  connection: AcpStructuredConnection
  cwd: string
  authMethodId?: string
  spec: AcpLaunchSpec
  logger: AcpStructuredSessionAdapterDeps['logger']
  prompt: string
  model?: string
  requestTimeoutMs: number
  signal: AbortSignal
  shouldExecute?: () => boolean
  onTainted?: () => void
}): Promise<string | null> {
  if (
    input.connection.exited ||
    input.connection.closed ||
    input.signal.aborted ||
    input.shouldExecute?.() === false
  ) {
    return null
  }
  const { spec, connection } = input
  const promptText = spec.dialect.escapeContextCommands?.(input.prompt) ?? input.prompt
  const failed = new AbortController()
  const deadline = new AbortController()
  const deadlineTimer = setTimeout(
    () => deadline.abort(new Error('Prompt suggestion timed out')),
    input.requestTimeoutMs
  )
  const turnSignal = AbortSignal.any([input.signal, failed.signal, deadline.signal])
  const promptId = randomUUID()
  let sessionId = ''
  let output = ''
  let failureNoticed = false
  let completed = false
  let startPromise: ReturnType<AcpStructuredConnection['start']> | null = null
  const terminal = Promise.withResolvers<{ stopReason: string }>()

  const unsubscribe = connection.subscribe((event) => {
    const params = event.kind === 'known' ? event.notification : event.raw
    const completion = acpTextTaskCompletion(
      spec.dialect,
      sessionId,
      promptId,
      'session/update',
      params
    )
    if (completion) {
      terminal.resolve(completion)
    }
    if (!sessionId || params.sessionId !== sessionId) {
      return
    }
    if (isAcpToolWork(params.update)) {
      failed.abort(new Error('Prompt suggestion sidecar attempted tool work'))
      return
    }
    const { text, failureNotice } = acpTextTaskReply(spec.dialect, event)
    failureNoticed ||= failureNotice
    if (output.length + text.length > MAX_OUTPUT_CHARS) {
      failed.abort(new Error('Prompt suggestion output exceeded limit'))
    } else {
      output += text
    }
  })

  try {
    startPromise = connection.start({
      cwd: input.cwd,
      mcpServers: [],
      authMethodId: input.authMethodId,
      authMethodUnavailableMessage: spec.authMethodUnavailableMessage
    })
    const started = await waitForPromiseWithSignal(startPromise, turnSignal)
    sessionId = started.sessionId
    const availableModels =
      started.response.models?.availableModels?.map((model) => model.modelId) ?? []
    const targetModel =
      spec.agent === 'antigravity'
        ? selectFastAntigravityModelId(availableModels, input.model)
        : input.model
    if (
      targetModel &&
      started.response.models?.currentModelId !== targetModel &&
      connection.setModel
    ) {
      await waitForPromiseWithSignal(connection.setModel(targetModel), turnSignal)
      turnSignal.throwIfAborted()
    }
    if (input.shouldExecute?.() === false) {
      return null
    }
    const response = await waitForPromiseWithSignal(
      Promise.race([
        connection.prompt([{ type: 'text', text: promptText }], { promptId, requestId: promptId }),
        terminal.promise
      ]),
      turnSignal
    )
    turnSignal.throwIfAborted()
    if (['cancelled', 'error', 'rate_limit'].includes(response.stopReason)) {
      throw new Error(`Prompt suggestion stopped with ${response.stopReason}`)
    }
    if (failureNoticed && !output.trim()) {
      throw new Error('Prompt suggestion received only a failure notice')
    }
    completed = true
    return output
  } finally {
    clearTimeout(deadlineTimer)
    unsubscribe()
    if (!completed) {
      input.onTainted?.()
    }
    if (sessionId && !connection.exited) {
      if (!completed) {
        await runProtocolCleanup(() => connection.cancel(), input.logger)
      }
      const sessionClosed = await runProtocolCleanup(
        () => connection.closeSession(sessionId),
        input.logger
      )
      if (!sessionClosed) {
        input.onTainted?.()
      }
    } else if (startPromise && !sessionId && !connection.exited) {
      void startPromise.then(
        (started) =>
          connection.exited
            ? undefined
            : runProtocolCleanup(() => connection.closeSession(started.sessionId), input.logger),
        () => undefined
      )
    }
  }
}
