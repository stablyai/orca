import {
  recordBotBudgetTerminalInput,
  requireBotBudgetLaunchAdmission
} from '../../../bot-budget-launch-admission'
import {
  isTerminalInputPaused,
  TerminalInputPausedError
} from '../../../terminal/input/terminal-input-admission'
import { isComposerOccupiedRefusal } from '../../../terminal/input/occupied-agent-composer'
import { defineMethod } from '../../core'
import { isUntypedTerminalInput } from '../../../../../shared/terminal/input/terminal-untyped-input'
import { assertTerminalAgentSendable } from '../../terminal/terminal-agent-send-guard'
import { TerminalSend } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import type { RuntimeTerminalSend } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import {
  assertTerminalSendExactPtyBinding,
  canonicalMobileViewportClient,
  getTerminalSendGuardRefusedReason,
  terminalInputSourceForClient,
  isTerminalSendGuardNotWritable,
  terminalSendAfterWrite,
  resolveMobileFloorClientId,
  validateMobileQueryReplyClientId,
  type MobileInputFloorClaimHolder
} from './terminal-input-delivery'
import { updateViewportForClient } from './terminal-viewport-update'
import { isGuardedCombinedTerminalSend } from './terminal-send-pre-wake-refusal'
import { assertTerminalSendTextsAllowed } from './terminal-send-text-check'
import {
  ensureUnsupportedTerminalPromptReceipt,
  observeReplayedTerminalPrompt
} from './terminal-prompt-receipt'
import { observeQuestionAnswerSend } from './terminal-send-question-answered'
import {
  TERMINAL_INPUT_SESSION_METHOD,
  withTerminalInputSequence
} from './terminal-send-input-sequence'

// Every refused send reports the same zero-byte result, with the guard's reason when it has one.
function refusedSend(
  handle: string,
  refusedReason?: NonNullable<ReturnType<typeof getTerminalSendGuardRefusedReason>>
) {
  return {
    send: { handle, accepted: false, bytesWritten: 0, ...(refusedReason ? { refusedReason } : {}) }
  }
}

export const TERMINAL_SEND_METHODS = [
  defineMethod({
    name: 'terminal.send',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalSend,
    handler: withTerminalInputSequence(
      async (
        params,
        {
          runtime,
          caller,
          orchestrationCaller,
          clientId,
          pairedDeviceId,
          signal,
          orchestrationMutation,
          recordMutationReceipt,
          markMutationEffectPossible,
          replayedMutationReceipt
        },
        assertSequenceBinding
      ) => {
        const inputSource = terminalInputSourceForClient(params.client, caller)
        await assertTerminalSendTextsAllowed(params, runtime)
        const canonicalClient = canonicalMobileViewportClient(params.client, pairedDeviceId)
        const queryReplyClientId = validateMobileQueryReplyClientId(
          params,
          clientId,
          canonicalClient
        )
        const replayObservation = await observeReplayedTerminalPrompt(
          runtime,
          params.terminal,
          replayedMutationReceipt,
          params.waitSubmitMs,
          signal
        )
        if (replayObservation) {
          return replayObservation
        }
        let budgetOwners: string[] = []
        if (params.agentPrompt || params.enter || (params.text && /[\r\n]/.test(params.text))) {
          budgetOwners = await requireBotBudgetLaunchAdmission(runtime, {
            caller: orchestrationCaller,
            handles: [params.terminal]
          })
        }
        if (isGuardedCombinedTerminalSend(params)) {
          return refusedSend(params.terminal)
        }
        // A slept agent resumes in place first, so every check below reads its woken process.
        if (params.inputKind !== 'query-reply' && (params.text || params.enter)) {
          await runtime.parts.resume.wakeSleptAgentHandle(params.terminal, { signal })
        }
        // Reject stale handles before evaluating driver/lock state on the wrong PTY (#7718).
        const leaf = runtime.resolveLiveLeafForHandle(params.terminal)
        const driver = leaf?.ptyId ? runtime.parts.views.getDriver(leaf.ptyId) : null
        if (
          queryReplyClientId &&
          leaf?.ptyId &&
          (!runtime.parts.views.isMobileTerminalQueryReplyAuthority(
            leaf.ptyId,
            queryReplyClientId
          ) ||
            !runtime.parts.views.shouldForwardTerminalQueryReply(leaf.ptyId, params.text!))
        ) {
          return refusedSend(params.terminal)
        }
        if (leaf?.ptyId && isTerminalInputPaused(runtime.parts.views, leaf.ptyId, inputSource)) {
          return refusedSend(params.terminal)
        }
        if (
          leaf?.ptyId &&
          inputSource === 'desktop' &&
          params.client?.type === 'desktop' &&
          params.claimViewport === true &&
          params.viewport &&
          // Only deliberate input may claim viewport ownership; focus/query sends otherwise trigger resize wars (#26469).
          !(
            typeof params.text === 'string' &&
            isUntypedTerminalInput(params.text) &&
            params.enter !== true &&
            params.interrupt !== true
          )
        ) {
          const claim = await updateViewportForClient(
            runtime,
            leaf.ptyId,
            `send:${params.client.id}`,
            params.client,
            params.viewport,
            'desktop',
            'refresh',
            true
          )
          // Without a stream, sends cannot safely claim ownership; refuse stale geometry.
          if (
            !claim.updated ||
            isTerminalInputPaused(runtime.parts.views, leaf.ptyId, inputSource)
          ) {
            return refusedSend(params.terminal)
          }
        }
        // Recheck permission and agent presence immediately before PTY acceptance.
        const assertSendPreconditions =
          params.requireAgentStatus === 'sendable'
            ? async (ptyId?: string): Promise<void> => {
                await assertTerminalAgentSendable({
                  runtime,
                  handle: params.terminal,
                  assertWritable: () => {
                    assertTerminalSendExactPtyBinding(runtime, params.terminal, ptyId)
                  }
                })
              }
            : undefined
        if (params.requireAgentStatus === 'sendable') {
          try {
            await assertSendPreconditions?.(leaf?.ptyId ?? undefined)
          } catch (error) {
            if (isTerminalSendGuardNotWritable(error)) {
              return refusedSend(params.terminal)
            }
            const refusedReason = getTerminalSendGuardRefusedReason(error)
            if (!refusedReason) {
              throw error
            }
            return refusedSend(params.terminal, refusedReason)
          }
        }
        const { requireStartupDialog } = params
        // Checked right before the bytes go out: the card's keys are aimed from the screen it was read off.
        const assertStartupDialogCurrent =
          requireStartupDialog !== undefined
            ? (ptyId?: string): void => {
                if (
                  !ptyId ||
                  !runtime.parts.agents.claimStartupDialogChoice(ptyId, requireStartupDialog)
                ) {
                  throw new Error('terminal_guard_not_writable')
                }
              }
            : undefined
        const mobileFloorClientId = resolveMobileFloorClientId(driver, canonicalClient)
        const mobileFloorClaim: MobileInputFloorClaimHolder = { current: null }
        // An agent's own prompt can start work in a terminal no bot owns, which only this can trace.
        let budgetWorkRecorded: Promise<void> | undefined
        const recordBudgetWork =
          orchestrationCaller && budgetOwners.length > 0
            ? (ptyId?: string) =>
                (budgetWorkRecorded ??= recordBotBudgetTerminalInput(runtime, budgetOwners, ptyId))
            : undefined
        const beforeWrite =
          recordBudgetWork ||
          assertSequenceBinding ||
          assertSendPreconditions ||
          assertStartupDialogCurrent ||
          (orchestrationMutation && params.agentPrompt === true)
            ? async (ptyId?: string): Promise<void> => {
                await recordBudgetWork?.(ptyId)
                assertSequenceBinding?.(ptyId)
                await assertSendPreconditions?.(ptyId)
                assertSequenceBinding?.(ptyId)
                assertStartupDialogCurrent?.(ptyId)
                if (orchestrationMutation && params.agentPrompt === true) {
                  markMutationEffectPossible?.()
                }
              }
            : undefined
        const useSettledAgentPrompt =
          params.agentPrompt === true &&
          typeof params.text === 'string' &&
          params.text.length > 0 &&
          params.enter === true &&
          params.interrupt !== true &&
          params.client?.type === 'desktop' &&
          (await runtime.parts.mail.isTerminalRunningSettledPromptAgent(params.terminal))
        const reserveWrite =
          params.inputKind !== 'query-reply' && leaf?.ptyId && mobileFloorClientId
            ? (ptyId: string): void => {
                const claim = runtime.parts.views.beginMobileInputFloor(ptyId, mobileFloorClientId)
                // A send that names no client only borrowed the floor, so it finishes after that phone leaves.
                if (!claim && canonicalClient) {
                  throw new Error('mobile_input_floor_unavailable')
                }
                mobileFloorClaim.current = claim
              }
            : undefined
        const answered = observeQuestionAnswerSend(params, runtime)
        const afterWrite = terminalSendAfterWrite(
          runtime,
          params,
          mobileFloorClientId,
          mobileFloorClaim
        )
        let result
        let acceptedPromptCheckpoint: { send: RuntimeTerminalSend } | undefined
        try {
          result = useSettledAgentPrompt
            ? await runtime.parts.input.sendTerminalAgentPrompt(params.terminal, params.text!, {
                inputKind: 'driving',
                inputSource,
                beforeWrite,
                refuseComposerDraft: 'person-typed',
                ...(afterWrite ? { afterWrite } : {}),
                observationSignal: signal,
                ...(orchestrationMutation
                  ? {
                      acceptQueued: true,
                      observationTimeoutMs: params.waitSubmitMs ?? 0,
                      requestId: orchestrationMutation.requestId,
                      onInputAccepted: (send) => {
                        acceptedPromptCheckpoint = { send }
                        recordMutationReceipt?.(acceptedPromptCheckpoint)
                      }
                    }
                  : {})
              })
            : await runtime.parts.input.sendTerminal(
                params.terminal,
                {
                  text: params.text,
                  enter: params.enter === true,
                  interrupt: params.interrupt === true
                },
                {
                  beforeWrite,
                  inputSource,
                  signal,
                  // Why: a wire write carries no provenance beyond a client's own query reply.
                  inputKind: params.inputKind === 'query-reply' ? 'query-reply' : 'driving',
                  ...(params.requireWriteSettlement || params.inputSequence
                    ? { requireWriteSettlement: true as const }
                    : {}),
                  ...(params.enter === true ? { waitForLaunchComposer: true as const } : {}),
                  ...(params.submitsPrompt || params.requireAgentStatus === 'sendable'
                    ? { submitsPrompt: true as const }
                    : {}),
                  ...(params.clientWriteId ? { finishOnceTyping: true as const } : {}),
                  ...(reserveWrite ? { reserveWrite } : {}),
                  ...(afterWrite ? { afterWrite } : {})
                }
              )
        } catch (error) {
          mobileFloorClaim.current?.rollback()
          if (acceptedPromptCheckpoint) {
            return acceptedPromptCheckpoint
          }
          const refusedReason = getTerminalSendGuardRefusedReason(error)
          if (refusedReason) {
            return refusedSend(params.terminal, refusedReason)
          }
          if (
            error instanceof TerminalInputPausedError ||
            isTerminalSendGuardNotWritable(error) ||
            isComposerOccupiedRefusal(error)
          ) {
            return refusedSend(params.terminal)
          }
          throw error
        }
        if (result.accepted !== true) {
          mobileFloorClaim.current?.rollback()
        }
        if (
          result.accepted === true &&
          params.enter === true &&
          params.client?.type === 'mobile' &&
          params.resolvedLaunchDraft
        ) {
          runtime.notifyNativeChatLaunchDraftResolved(params.terminal, params.resolvedLaunchDraft)
        }
        if (orchestrationMutation && params.agentPrompt === true && !result.prompt) {
          result = ensureUnsupportedTerminalPromptReceipt(
            runtime,
            params.terminal,
            orchestrationMutation.requestId,
            result
          )
        }
        // Deliberate mobile input claims its driver floor; clientless sends use the current mobile driver.
        return { send: answered(result) }
      }
    )
  }),
  TERMINAL_INPUT_SESSION_METHOD
]
