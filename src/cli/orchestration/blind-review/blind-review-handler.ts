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
import {
  LocalRequestTooLargeError,
  RuntimeClientError,
  RuntimeRpcFailureError
} from '../../runtime/connection/types'
import { printOrchestrationReceipt } from '../agent-view'
import { runBlindReview, snapshot } from './blind-review'

async function requestReview(ctx: HandlerContext): Promise<ReviewReceipt> {
  const { flags } = ctx
  rejectRemoteSelectionFlags(flags, 'blind review. Run the command on the intended host.')
  const endpoint = !flags.has('agent') && !flags.has('effort')
  if (process.env.ORCA_CLI_CWD || flags.has('host') || (!endpoint && ctx.client.isRemote)) {
    throw new RuntimeClientError(
      'invalid_environment',
      'Run blind review directly on the intended local host.'
    )
  }
  const model = getRequiredStringFlag(flags, 'model')
  if (endpoint) {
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
      'Choose an Orca agent ID and an exact model. Antigravity requires gemini-4-neon on Linux. Check the requested effort.'
    )
  }
  try {
    const { result } = await ctx.client.call<ReviewReceipt>('agent.blindReview', selection.data, {
      timeoutMs: BLIND_REVIEW_TIMEOUT_MS + 15_000
    })
    if (
      result.requestedModel === model &&
      typeof result.model === 'string' &&
      result.model.length > 0 &&
      result.model.length <= 256 &&
      !/[\s\p{Cc}]/u.test(result.model) &&
      result.inputSha256 === inputSha256 &&
      typeof result.report === 'string' &&
      result.report.trim()
    ) {
      return { requestedModel: model, model: result.model, inputSha256, report: result.report }
    }
  } catch (error) {
    if (error instanceof LocalRequestTooLargeError) {
      throw error
    }
    if (error instanceof RuntimeRpcFailureError && error.code === 'runtime_busy') {
      throw new RuntimeClientError('runtime_busy', 'Blind review is busy. Retry later.')
    }
    // Provider diagnostics can contain the packet or account details.
  }
  throw new RuntimeClientError(
    'blind_review_failed',
    'Blind review failed. Check the model ID, isolation support and selected account or agent-specific model connection. No fallback was attempted.'
  )
}

export const BLIND_REVIEW_HANDLERS: Record<string, CommandHandler> = {
  'orchestration blind-review': async (ctx) => {
    const result = await requestReview(ctx)
    printOrchestrationReceipt(
      { id: 'local', ok: true, result, _meta: { runtimeId: 'local' } },
      ctx,
      ({ requestedModel, model, inputSha256, report }) =>
        `requestedModel=${requestedModel} model=${model} inputSha256=${inputSha256}\n${escapeTerminalControlCharacters(report)}`
    )
  }
}
