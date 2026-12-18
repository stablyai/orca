import {
  AgentBlindReviewParams,
  BLIND_REVIEW_BYTES,
  BLIND_REVIEW_TIMEOUT_MS,
  type ReviewReceipt
} from '../../../shared/rpc-contract/agent-blind-review-params'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import { readStdin } from '../../arguments/flag-or-stdin-payload'
import { getRequiredStringFlag } from '../../arguments/flags'
import type { CommandHandler, HandlerContext } from '../../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../../dispatch/remote-selection-flag-rejection'
import { RuntimeClientError } from '../../runtime/connection/types'
import { printOrchestrationReceipt } from '../agent-view'
import { runBlindReview, snapshot } from './blind-review'

async function requestReview({ flags, client }: HandlerContext): Promise<ReviewReceipt> {
  rejectRemoteSelectionFlags(flags, 'blind review. Run the command on the intended host.')
  if (process.env.ORCA_CLI_CWD || client.isRemote) {
    throw new RuntimeClientError(
      'invalid_environment',
      'Run blind review directly on the intended local host.'
    )
  }
  const model = getRequiredStringFlag(flags, 'model')
  if (!flags.has('agent') && !flags.has('effort')) {
    return runBlindReview({
      model,
      endpoint: process.env.ORCA_BLIND_REVIEW_URL,
      apiKey: process.env.ORCA_BLIND_REVIEW_API_KEY,
      input: await readStdin('blind review packet', BLIND_REVIEW_BYTES)
    })
  }

  const agent = getRequiredStringFlag(flags, 'agent')
  const effort = flags.has('effort') ? getRequiredStringFlag(flags, 'effort') : undefined
  const { packet, inputSha256 } = snapshot(
    await readStdin('blind review packet', BLIND_REVIEW_BYTES)
  )
  const selection = AgentBlindReviewParams.safeParse({
    agent,
    model,
    effort,
    packet
  })
  if (!selection.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Choose codex or claude with an exact model ID, or antigravity with gemini-4-neon on Linux. Check the requested effort.'
    )
  }
  try {
    const { result } = await client.call<ReviewReceipt>('agent.blindReview', selection.data, {
      timeoutMs: BLIND_REVIEW_TIMEOUT_MS + 15_000
    })
    if (
      result.model === model &&
      result.inputSha256 === inputSha256 &&
      typeof result.report === 'string' &&
      result.report.trim()
    ) {
      return { model, inputSha256, report: result.report }
    }
  } catch {
    // Provider diagnostics can contain the packet or account details.
  }
  throw new RuntimeClientError(
    'blind_review_failed',
    'Native blind review failed. Check the local Orca and provider versions, selected account, model ID and isolation support. No fallback was attempted.'
  )
}

export const BLIND_REVIEW_HANDLERS: Record<string, CommandHandler> = {
  'orchestration blind-review': async (ctx) => {
    const result = await requestReview(ctx)
    printOrchestrationReceipt(
      { id: 'local', ok: true, result, _meta: { runtimeId: 'local' } },
      ctx,
      ({ model, inputSha256, report }) =>
        `model=${model} inputSha256=${inputSha256}\n${escapeTerminalControlCharacters(report)}`
    )
  }
}
