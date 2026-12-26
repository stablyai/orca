import type { CommandHandler } from '../../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag
} from '../../arguments/flags'
import { printResult } from '../../output/command-result-output'
import { renderCommand } from '../recovery/orchestration-mutation-recovery'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ORCHESTRATION_ASK_RETURNS_AT_ONCE_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { resolveOrchestrationCliExecutable } from '../recovery/orchestration-recovery-command'
import {
  clampOrchestrationAskTimeoutMs,
  ORCHESTRATION_ASK_MAX_TIMEOUT_MS,
  resolveOrchestrationAskClientTimeoutMs
} from '../../../shared/orchestration/mailbox/orchestration-ask-timeout'
import type { LegacyCompatibilityResult } from '../../../shared/orchestration/mailbox/orchestration-check-output'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { withReceiptNext } from '../receipt-next-text'
import { askView, type AskResult } from './ask-agent-view'
import {
  isSenderUnverified,
  SENDER_NOT_VERIFIED
} from '#shared/orchestration/mailbox/sender-verification'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import { printOrchestrationResult } from '../agent-view'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import {
  flushOrchestrationStdout,
  resolveCompatibilityCliCommand,
  resolvePackagedWindowsCompatibilityCommand
} from '../recovery/runtime-compatibility'
import { resolveOrchestrationTerminalHandle } from '../identity/terminal-identity'
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'

async function runtimeLacksAskAtOnce(client: RuntimeClient): Promise<boolean> {
  const status = await client.call<RuntimeStatus>('status.get')
  return !status.result.capabilities?.includes(ORCHESTRATION_ASK_RETURNS_AT_ONCE_RUNTIME_CAPABILITY)
}

export const ORCHESTRATION_QUESTION_HANDLER: Record<string, CommandHandler> = {
  'orchestration ask': async ({ flags, client, json }) => {
    const parsedTimeoutMs = getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms')
    if (parsedTimeoutMs !== undefined && parsedTimeoutMs > ORCHESTRATION_ASK_MAX_TIMEOUT_MS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--timeout-ms must be at most ${ORCHESTRATION_ASK_MAX_TIMEOUT_MS} (30 minutes) per wait. For longer waits, resume the same question after a timeout.`
      )
    }
    const timeoutMs = clampOrchestrationAskTimeoutMs(parsedTimeoutMs)
    // An empty --to must not fall back to the coordinator while the caller named another run.
    const toFlag = getPresentStringFlag(flags, 'to')
    const from = await resolveOrchestrationTerminalHandle(flags, client, 'from')
    // A whitespace-only question passes the server's presence check and would deliver a blank question.
    const question = getPresentNonBlankStringFlag(flags, 'question')
    const resume = getOptionalStringFlag(flags, 'resume')
    if ((question ? 1 : 0) + (resume ? 1 : 0) !== 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Choose exactly one of --question or --resume.'
      )
    }
    if (resume && flags.has('options')) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--options is only valid when creating a new question.'
      )
    }
    // Only a new question returns at once, and only from an Orca that can; resume and --wait still wait.
    const wait =
      resume !== undefined ||
      flags.has('wait') ||
      (await runtimeLacksAskAtOnce(client).catch(() => true))
    const to = toFlag ? await resolveRecipientReference(client, toFlag) : toFlag
    const result = await callOrchestrationMutation<{
      answer: string | null
      messageId: string | null
      threadId: string
      timedOut: boolean
      timeoutMs?: number
      cancelled?: boolean
      connectionLost?: boolean
      answerMessageId?: string | null
      pending?: boolean
      next?: string
      sender_unverified?: number
      legacyCompatibility?: LegacyCompatibilityResult
    }>(
      client,
      flags,
      'orchestration.ask',
      {
        to,
        run: getOptionalStringFlag(flags, 'run'),
        question,
        resume,
        options: getOptionalStringFlag(flags, 'options'),
        timeoutMs: parsedTimeoutMs === undefined ? undefined : timeoutMs,
        ...(wait ? {} : { wait: false }),
        from,
        compatibilityCliCommand: resolveCompatibilityCliCommand(),
        compatibilityWindowsCommand: resolvePackagedWindowsCompatibilityCommand()
      },
      // Outlive the server timeout so its result arrives before the transport aborts.
      {
        timeoutMs: resolveOrchestrationAskClientTimeoutMs(parsedTimeoutMs),
        orchestrationCapability: getOptionalStringFlag(flags, 'dispatch-capability')
      }
    )
    if (!flags.has('full')) {
      printOrchestrationResult(
        result,
        json,
        askView({
          from,
          dispatchCapability: getOptionalStringFlag(flags, 'dispatch-capability'),
          timeoutMs
        })
      )
      await finishLegacyAsk(client, from, result.result)
      return
    }
    if (json) {
      printResult(result, true, () => '')
    } else if (result.result.pending) {
      console.log(withReceiptNext(`Question ${result.result.messageId} sent.`, result.result))
    } else if (result.result.legacyCompatibility?.resumeRequired) {
      console.log(`Question ${result.result.messageId} committed.`)
      console.log(`Resume with: ${result.result.legacyCompatibility.resumeCommand}`)
    } else if (result.result.answer !== null) {
      const mark = isSenderUnverified(result.result) ? `[${SENDER_NOT_VERIFIED}]\n` : ''
      const answer = result.result.answer.replaceAll('\r\n', '\n')
      console.log(`${mark}${escapeTerminalControlCharacters(answer)}`)
    }
    if (result.result.legacyCompatibility?.resumeRequired) {
      await flushOrchestrationStdout()
      process.exitCode = 75
      return
    }
    const answerAck = result.result.legacyCompatibility?.answerAcknowledgement
    if (answerAck && result.result.answer !== null) {
      await flushOrchestrationStdout()
      await client.call('orchestration.check', {
        terminal: from,
        compatibilityQuestionAck: JSON.stringify(answerAck)
      })
    }
    if (result.result.timedOut) {
      if (!json) {
        // Report the server's effective budget, which may be clamped below the requested timeout.
        const waitedMs = result.result.timeoutMs ?? timeoutMs
        const messageId = result.result.messageId
        const dispatchCapability = getOptionalStringFlag(flags, 'dispatch-capability')
        const resumeCommand =
          messageId === null
            ? undefined
            : renderCommand([
                resolveOrchestrationCliExecutable(),
                'orchestration',
                'ask',
                // A session's resume is flagless: its injected id names it again.
                ...(from ? ['--from', from] : []),
                ...(dispatchCapability ? ['--dispatch-capability', dispatchCapability] : []),
                '--resume',
                messageId,
                '--timeout-ms',
                String(waitedMs)
              ])
        console.error(
          resumeCommand
            ? `ask timeout after ${waitedMs}ms; question is still pending (messageId: ${messageId}). Resume waiting; do not ask again:\n${resumeCommand}`
            : `ask timeout after ${waitedMs}ms; question identity was not returned, so it cannot be resumed safely.`
        )
      }
      process.exitCode = 1
    }
    if (result.result.cancelled) {
      if (!json) {
        console.error(
          result.result.connectionLost
            ? `ask connection closed (question ${result.result.messageId})`
            : `ask cancelled (question ${result.result.messageId})`
        )
      }
      process.exitCode = 1
    }
  }
}

// Legacy hosts need stdout flushed before exit 75, and the answer acknowledged once printed.
async function finishLegacyAsk(
  client: RuntimeClient,
  from: string | undefined,
  value: AskResult
): Promise<void> {
  const legacy = value.legacyCompatibility
  const answerAck =
    !legacy?.resumeRequired && value.answer !== null ? legacy?.answerAcknowledgement : undefined
  if (legacy?.resumeRequired || answerAck) {
    await flushOrchestrationStdout()
  }
  if (answerAck) {
    await client.call('orchestration.check', {
      terminal: from,
      compatibilityQuestionAck: JSON.stringify(answerAck)
    })
  }
}
