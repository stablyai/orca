import { claudeHelperLoginProblem } from '../../claude-accounts/runtime-auth/claude-login-renewal-due'
import type { GenerationArgument } from '../../../shared/source-control/ai/generation/generation-argument'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { mergeCommandEnvironment } from '../../../shared/shell/launch/command-environment'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import {
  resolveCodexHomeProcessLockKeyForSpawnEnv,
  withCodexHomeProcessLock
} from '../../codex-cli/codex-home-process-lock'
import {
  CANCELED_GENERATION_RESULT,
  runCancelableLocalGeneration,
  clearLocalGenerationCancelToken,
  localGenerationLaneKey,
  setLocalGenerationCancelToken
} from './source-control-generation-lanes'
import { runLocalSourceControlPlan } from './source-control-local-process'
import { prepareSourceControlReadOnlyPlan } from '../policies/source-control-read-only-policy'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from './source-control-generation-limits'
import { textGenerationFailure } from '../../../shared/text-generation/text-generation-failure-copy'
import type {
  InternalTextGenerationResult,
  LocalGenerationTarget,
  LocalProcessExecution,
  SpawnSourceControlAgent,
  TextGenerationOperation
} from '../source-control-text-generation-types'

export function runLocalPlanForAgent(input: {
  agentId: string
  plan: CommitMessagePlan<GenerationArgument>
  target: LocalGenerationTarget
  operation: TextGenerationOperation
  spawnAgent: SpawnSourceControlAgent
  shouldExecute?: () => boolean
  /** How long the agent may run; the source-control default when absent. */
  timeoutMs?: number
}): Promise<InternalTextGenerationResult> {
  const needsPolicy = ['codex', 'kimi', 'dsh', 'antigravity', 'amp', 'muse'].includes(input.agentId)
  const wslDistro =
    input.plan.promptFile || input.plan.taskFiles?.length || needsPolicy
      ? (wslDistroForCommand(input.target.cwd, input.target.wslDistro) ?? undefined)
      : input.target.wslDistro
  const target = {
    ...input.target,
    wslDistro,
    env: mergeCommandEnvironment(
      input.target.env,
      input.plan.env,
      wslDistro ? 'linux' : process.platform
    )
  }
  const totalTimeoutMs = input.timeoutMs ?? SOURCE_CONTROL_GENERATION_TIMEOUT_MS
  const launch = (plan: CommitMessagePlan<GenerationArgument>, timeoutMs?: number) =>
    runLocalSourceControlPlan({
      plan,
      cwd: input.target.cwd,
      env: wslDistro ? input.target.env : target.env,
      operation: input.operation,
      laneId: input.target.laneId,
      wslDistro,
      spawnAgent: (launch) => input.spawnAgent({ ...launch, agentId: input.agentId }),
      timeoutMs: timeoutMs ?? input.timeoutMs
    })
  if (
    input.agentId === 'claude' &&
    !wslDistro &&
    [
      'conversation-name',
      'dictation-cleanup',
      'branch-name',
      'commit-message',
      'jira-issue-summary',
      'pull-request-fields'
    ].includes(input.operation)
  ) {
    const deadlineAt = Date.now() + totalTimeoutMs
    return runCancelableLocalGeneration<InternalTextGenerationResult>(
      input.operation,
      target.cwd,
      async (isCanceled, signal) => {
        if (isCanceled() || input.shouldExecute?.() === false) {
          return CANCELED_GENERATION_RESULT
        }
        const problem = await claudeHelperLoginProblem(
          target.env ?? process.env,
          target.cwd,
          signal
        )
        if (isCanceled() || input.shouldExecute?.() === false) {
          return CANCELED_GENERATION_RESULT
        }
        const remaining = deadlineAt - Date.now()
        if (signal.aborted || remaining <= 0) {
          return {
            success: false,
            ...textGenerationFailure('timedOut', {
              seconds: SOURCE_CONTROL_GENERATION_TIMEOUT_MS / 1000
            })
          }
        }
        if (problem) {
          // Naming already seeded a local title. A skip must not schedule retries.
          return input.operation === 'conversation-name'
            ? CANCELED_GENERATION_RESULT
            : { success: false, error: problem }
        }
        const execution = launch(input.plan, remaining)
        return input.shouldExecute
          ? execution.result.finally(() => execution.processClosed)
          : execution.result
      },
      target.laneId,
      totalTimeoutMs
    )
  }
  const prepare = (): LocalProcessExecution<InternalTextGenerationResult> => {
    const result = Promise.withResolvers<InternalTextGenerationResult>()
    const canceled = new AbortController()
    const deadlineAt = Date.now() + totalTimeoutMs
    const deadline = AbortSignal.timeout(totalTimeoutMs)
    const signal = AbortSignal.any([canceled.signal, deadline])
    const lane = localGenerationLaneKey(input.operation, input.target.cwd, input.target.laneId)
    const failure = (): InternalTextGenerationResult =>
      canceled.signal.aborted || input.shouldExecute?.() === false
        ? { success: false, error: 'Generation canceled.', canceled: true }
        : {
            success: false,
            ...(deadline.aborted
              ? textGenerationFailure('timedOut', {
                  seconds: totalTimeoutMs / 1000
                })
              : textGenerationFailure('agentCouldNotStart', { label: input.plan.label }))
          }
    const abort = () => result.resolve(failure())
    const cancel = () => canceled.abort()
    setLocalGenerationCancelToken(lane, cancel)
    signal.addEventListener('abort', abort, { once: true })
    let preparation: LocalProcessExecution<CommitMessagePlan<GenerationArgument>> | undefined
    let execution: LocalProcessExecution<InternalTextGenerationResult> | undefined
    const processClosed = (async () => {
      try {
        if (input.shouldExecute?.() === false) {
          canceled.abort()
        }
        signal.throwIfAborted()
        preparation = prepareSourceControlReadOnlyPlan({ ...input, target, signal })
        const plan = await preparation.result
        await preparation.processClosed
        signal.throwIfAborted()
        if (input.shouldExecute?.() === false) {
          canceled.abort()
          signal.throwIfAborted()
        }
        signal.removeEventListener('abort', abort)
        execution = launch(plan, Math.max(1, deadlineAt - Date.now()))
        result.resolve(await execution.result)
      } catch {
        result.resolve(failure())
      } finally {
        signal.removeEventListener('abort', abort)
        clearLocalGenerationCancelToken(lane, cancel)
        await preparation?.processClosed
        await execution?.processClosed
      }
    })()
    return { result: result.promise, processClosed }
  }
  const start = ():
    | LocalProcessExecution<InternalTextGenerationResult>
    | Promise<LocalProcessExecution<InternalTextGenerationResult>> => {
    if (needsPolicy) {
      return prepare()
    }
    return input.shouldExecute?.() === false
      ? {
          result: Promise.resolve({
            success: false,
            error: 'Generation canceled.',
            canceled: true
          }),
          processClosed: Promise.resolve()
        }
      : launch(input.plan)
  }
  if (input.agentId !== 'codex') {
    const execution = start()
    return Promise.resolve(execution).then((execution) =>
      input.shouldExecute
        ? execution.result.finally(() => execution.processClosed)
        : execution.result
    )
  }
  return runCodexLocalPlanUnderHomeLock(
    start,
    target,
    input.operation,
    input.plan.env,
    !!input.shouldExecute
  )
}

function runCodexLocalPlanUnderHomeLock(
  start: () =>
    | LocalProcessExecution<InternalTextGenerationResult>
    | Promise<LocalProcessExecution<InternalTextGenerationResult>>,
  target: LocalGenerationTarget,
  operation: TextGenerationOperation,
  commandEnv?: Record<string, string>,
  awaitSettlement = false
): Promise<InternalTextGenerationResult> {
  const laneKey = localGenerationLaneKey(operation, target.cwd, target.laneId)
  let canceledWhileQueued = false
  let publishResult!: (result: InternalTextGenerationResult) => void
  let rejectResult!: (error: unknown) => void
  let resultPublished = false
  const result = new Promise<InternalTextGenerationResult>((resolve, reject) => {
    publishResult = (value) => {
      if (!resultPublished) {
        resultPublished = true
        resolve(value)
      }
    }
    rejectResult = reject
  })
  const queuedCancel = (): void => {
    canceledWhileQueued = true
    publishResult({ success: false, error: 'Generation canceled.', canceled: true })
  }
  setLocalGenerationCancelToken(laneKey, queuedCancel)
  const operationSettled = withCodexHomeProcessLock(
    resolveCodexHomeProcessLockKeyForSpawnEnv(target.env, target.wslDistro, commandEnv),
    async () => {
      if (canceledWhileQueued) {
        publishResult({ success: false, error: 'Generation canceled.', canceled: true })
        return
      }
      const execution = await start()
      try {
        publishResult(await execution.result)
      } catch (error) {
        if (!resultPublished) {
          rejectResult(error)
        }
      } finally {
        await execution.processClosed
      }
    }
  )
    .catch((error: unknown) => {
      if (!resultPublished) {
        rejectResult(error)
      }
    })
    .finally(() => clearLocalGenerationCancelToken(laneKey, queuedCancel))
  return awaitSettlement ? result.finally(() => operationSettled) : result
}

export function runCodexProcessWithHomeLock<T>(
  lockKey: string,
  start: () => LocalProcessExecution<T>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    void withCodexHomeProcessLock(lockKey, async () => {
      const execution = start()
      try {
        resolve(await execution.result)
      } catch (error) {
        reject(error)
      } finally {
        await execution.processClosed
      }
    }).catch(reject)
  })
}
