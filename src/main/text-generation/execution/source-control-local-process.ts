import { StringDecoder } from 'node:string_decoder'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { onHostShutdown } from '../../host/host-shutdown-state'
import { awaitProviderChildSpawn } from '../../provider-process/provider-child'
import { generationArgumentText } from '#shared/source-control/ai/generation/generation-argument'
import { textGenerationFailure } from '#shared/text-generation/text-generation-failure-copy'
import { killSourceControlAgentProcess } from './source-control-agent-termination'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { prepareWslPrompt, stageLocalPromptFiles } from '../prompts/source-control-prompt-files'
import { producePromptRecords } from '../prompts/source-control-prompt-producer'
import { argumentBudgetFailure } from './source-control-command-line-budget'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { WindowsCmdLineBreakError } from '@orca/process-host/windows-command-line'
import { WindowsCommandLineBudgetError } from '#shared/shell/launch/windows-command-line-budget'
import {
  agentHostFailure,
  finalizeFromAgentOutput,
  userFacingUnsafeWindowsBatchArgs
} from '../failures/source-control-agent-failure'
import { logLocalGeneratorFailure } from '../failures/text-generation-log-fields'
import {
  clearLocalGenerationCancelToken,
  localGenerationLaneKey,
  setLocalGenerationCancelToken
} from './source-control-generation-lanes'
import {
  MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES,
  SOURCE_CONTROL_GENERATION_TIMEOUT_MS
} from './source-control-generation-limits'
import type {
  InternalTextGenerationResult,
  LocalProcessExecution,
  LocalSourceControlPlanInput
} from '../source-control-text-generation-types'

export function runLocalSourceControlPlan(
  input: LocalSourceControlPlanInput
): LocalProcessExecution<InternalTextGenerationResult> {
  let { plan } = input
  const { cwd, operation, laneId } = input
  const distro =
    plan.promptFile || plan.taskFiles?.length ? wslDistroForCommand(cwd, input.wslDistro) : null
  const guest = distro ? prepareWslPrompt(plan, distro) : undefined
  let closed = false
  let promptDirectory: string | undefined
  let markProcessClosed!: () => void
  const processClosed = new Promise<void>((resolve) => {
    markProcessClosed = () => {
      closed = true
      if (promptDirectory) {
        const directory = promptDirectory
        promptDirectory = undefined
        void removeTree(directory).catch(() => {
          console.error('[commit-message] Failed to remove generation prompt')
        })
      }
      resolve()
    }
  })
  const labelValue = { label: plan.label }
  const couldNotStart = textGenerationFailure('agentCouldNotStart', labelValue)
  const result = new Promise<InternalTextGenerationResult>((resolve) => {
    let child: ReturnType<LocalSourceControlPlanInput['spawnAgent']>
    try {
      plan =
        guest?.plan ??
        stageLocalPromptFiles(plan, (directory) => {
          promptDirectory = directory
        })
      // Reject oversized argv before opaque E2BIG spawn failure so users can act on the prompt-size limit.
      const budgetFailure = argumentBudgetFailure(plan)
      if (budgetFailure) {
        markProcessClosed()
        resolve({ success: false, ...budgetFailure })
        return
      }
      child = input.spawnAgent({
        binary: plan.binary,
        args: plan.args.map(generationArgumentText),
        literalArgIndices: plan.args.flatMap((arg, index) =>
          typeof arg === 'string' ? [] : [index]
        ),
        cwd,
        env: input.env,
        commandEnv: plan.env,
        wslDistro: distro ?? input.wslDistro,
        ...(guest ? { preparation: guest.preparation } : {}),
        stdinMode: 'pipe',
        useCwdForNative: true,
        mayStartLastingProcess: input.mayStartLastingProcess
      })
    } catch (error) {
      markProcessClosed()
      if (error instanceof WindowsCommandLineBudgetError) {
        resolve({
          success: false,
          ...textGenerationFailure('promptTooLargeForWindows', labelValue)
        })
        return
      }
      if (error instanceof WindowsCmdLineBreakError) {
        resolve({ success: false, ...userFacingUnsafeWindowsBatchArgs(plan.label) })
        return
      }
      if (errnoCodeOrUnknown(error) === 'ENOENT') {
        resolve({
          success: false,
          ...textGenerationFailure('agentBinaryNotFound', {
            binary: plan.binary,
            label: plan.label
          })
        })
        return
      }
      logLocalGeneratorFailure('[commit-message] Failed to spawn local generator:', operation)
      resolve({ success: false, ...couldNotStart })
      return
    }

    const stop = new AbortController()
    const timeoutMs = input.timeoutMs ?? SOURCE_CONTROL_GENERATION_TIMEOUT_MS
    let deadline = Number.POSITIVE_INFINITY
    let stdout = ''
    let stderr = ''
    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')
    let stdoutBytes = 0
    let stderrBytes = 0
    let outputLimitExceeded = false
    let settled = false
    const laneKey = localGenerationLaneKey(operation, cwd, laneId)
    let timer: ReturnType<typeof setTimeout> | null = null
    let terminal = false
    let terminationComplete: Promise<void> | null = null
    let detachChildListeners = (): void => {}
    let unsubscribeShutdown = (): void => {}
    const active = (): boolean =>
      !settled && !terminal && !stop.signal.aborted && Date.now() < deadline
    const startTermination = (): void => {
      stop.abort()
      terminationComplete ??= killSourceControlAgentProcess(child).catch(() => {
        console.error('[commit-message] Local generator termination failed')
      })
    }
    const markClosedAfterTermination = (): void => {
      if (terminal && settled) {
        void (terminationComplete ?? Promise.resolve()).then(markProcessClosed)
      }
    }
    const finalize = (value: InternalTextGenerationResult): void => {
      if (settled) {
        return
      }
      settled = true
      stop.abort()
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      unsubscribeShutdown()
      unsubscribeShutdown = () => {}
      detachChildListeners()
      clearLocalGenerationCancelToken(laneKey, cancel)
      resolve(value)
      markClosedAfterTermination()
    }
    const cancel = (): void => {
      startTermination()
      finalize({
        success: false,
        error: 'Generation canceled.',
        canceled: true
      })
    }
    setLocalGenerationCancelToken(laneKey, cancel)
    unsubscribeShutdown = onHostShutdown(cancel)
    const armTimer = (): void => {
      if (settled || terminal || timer !== null) {
        return
      }
      deadline = Date.now() + timeoutMs
      timer = setTimeout(() => {
        startTermination()
        finalize({
          success: false,
          ...textGenerationFailure('timedOut', {
            seconds: Math.round(timeoutMs / 1000)
          })
        })
      }, timeoutMs)
    }
    if (child.pid === undefined && child.ready) {
      void awaitProviderChildSpawn(child).then(armTimer)
    } else {
      armTimer()
    }

    const onStdoutData = (chunk: Buffer): void => {
      stdoutBytes += chunk.byteLength
      if (stdoutBytes > MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES) {
        outputLimitExceeded = true
        startTermination()
        return
      }
      stdout += stdoutDecoder.write(chunk)
    }
    const onStderrData = (chunk: Buffer): void => {
      if (settled) {
        return
      }
      stderrBytes += chunk.byteLength
      if (stderrBytes > MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES) {
        outputLimitExceeded = true
        startTermination()
        return
      }
      stderr += stderrDecoder.write(chunk)
    }
    const onError = (error: Error): void => {
      if (!child.pid) {
        markProcessClosed()
      } else if (!terminal && child.exitCode == null && child.signalCode == null) {
        startTermination()
      }
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        finalize({
          success: false,
          ...textGenerationFailure('agentBinaryNotFound', {
            binary: plan.binary,
            label: plan.label
          })
        })
        return
      }
      logLocalGeneratorFailure('[commit-message] Local generator failed after spawn:', operation)
      finalize({ success: false, ...textGenerationFailure('agentFailedToStart', labelValue) })
    }
    const onClose = (code: number | null): void => {
      terminal = true
      stop.abort()
      child.off?.('close', onClose)
      markClosedAfterTermination()
      if (settled) {
        return
      }
      if (outputLimitExceeded) {
        finalize({ success: false, ...textGenerationFailure('outputTooLarge', labelValue) })
        return
      }
      if (child.outcomeLost) {
        finalize({ success: false, ...agentHostFailure(plan.label) })
        return
      }
      let outputResult: InternalTextGenerationResult
      try {
        stdout += stdoutDecoder.end()
        stderr += stderrDecoder.end()
        outputResult = finalizeFromAgentOutput({
          code,
          stdout,
          stderr,
          label: plan.label,
          outputFormat: plan.outputFormat,
          operation
        })
      } catch {
        // A parse error can quote the output it failed on.
        logLocalGeneratorFailure(
          '[commit-message] Failed to parse local generator output:',
          operation
        )
        outputResult = {
          success: false,
          ...textGenerationFailure('agentReportedError', labelValue)
        }
      }
      finalize(outputResult)
    }
    child.stdin?.on?.('error', (error: Error) => {
      if (active()) {
        startTermination()
        onError(error)
      }
    })
    child.stdin?.on?.('close', () => {
      if (guest && active() && !child.stdin?.writableEnded) {
        startTermination()
        onError(new Error('Generation input closed.'))
      }
    })
    child.stdout?.on('data', onStdoutData)
    if (guest) {
      child.stderr?.on('data', (chunk: Buffer) => {
        const proved = guest.observe(chunk, onStderrData)
        if (proved) {
          promptDirectory = guest.cleanupPath
          if (closed) {
            markProcessClosed()
          }
          if (active() && child.stdin) {
            void producePromptRecords(child.stdin, guest.records(), stop.signal, active).catch(
              (error: unknown) => {
                if (active()) {
                  startTermination()
                  onError(error instanceof Error ? error : new Error(String(error)))
                }
              }
            )
          }
        }
      })
    } else {
      child.stderr?.on('data', onStderrData)
    }
    child.on('error', onError)
    child.on('close', onClose)
    child.on('exit', () => {
      terminal = true
      stop.abort()
      markClosedAfterTermination()
    })
    detachChildListeners = () => {
      child.stdout?.off?.('data', onStdoutData)
      child.stderr?.off?.('data', onStderrData)
    }
    try {
      if (settled) {
        // Already canceled on shutdown; let termination and close settle processClosed.
      } else if (!guest) {
        child.stdin?.end(plan.stdinPayload ?? undefined)
      } else if (!child.stdin) {
        throw new Error('Generation input is unavailable.')
      }
    } catch (error) {
      startTermination()
      onError(error instanceof Error ? error : new Error(String(error)))
    }
  })
  return { result, processClosed }
}
