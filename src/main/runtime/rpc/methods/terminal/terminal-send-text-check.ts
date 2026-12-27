import type { z } from 'zod'
import { runKeyedSerializedOperation } from '../../../../../shared/concurrency/keyed-serialized-operations'
import type { TerminalSend } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../../ai-vault/structured-sessions/structured-session-ownership'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { assertTerminalSendTextsWithinLimit } from './terminal-send-pre-wake-refusal'

const checksByTerminal = new Map<string, Promise<void>>()

/** Checks a send's texts in arrival order per terminal, so an Enter cannot overtake a long paste still being read. */
export function assertTerminalSendTextsAllowed(
  params: z.infer<typeof TerminalSend>,
  runtime: OrcaRuntimeService
): Promise<void> {
  const check = async (): Promise<void> => {
    await assertTerminalSendTextsWithinLimit(params)
    for (const text of [params.text, params.resolvedLaunchDraft?.text]) {
      if (text) {
        await assertLegacyAiVaultResumeCommandAllowed(
          text,
          () => runtime.ensureStructuredAgentSessionHost(),
          () => runtime.parts.resume.resolveTerminalResumeScopeForHandle(params.terminal)
        )
      }
    }
  }
  return params.interrupt === true || params.inputKind === 'query-reply'
    ? check()
    : runKeyedSerializedOperation(checksByTerminal, params.terminal, check)
}
