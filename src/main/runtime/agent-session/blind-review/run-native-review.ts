import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serializeReview } from '../../../../shared/agent-conversations/blind-review-snapshot'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  BLIND_REVIEW_BYTES,
  BLIND_REVIEW_TIMEOUT_MS,
  type NativeReview,
  type ReviewReceipt
} from '../../../../shared/rpc-contract/agent-blind-review-params'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import type {
  StructuredAgentModelCatalogContext,
  StructuredAgentModelCatalogDeps
} from '../installation/structured-agent-runtime-registration-types'
import { reviewWithAntigravity } from './antigravity-review'
import { reviewWithClaude } from './claude-review'
import { reviewWithCodex } from './codex-review'

export type ReviewLaunch = StructuredAgentModelCatalogContext & {
  home: string
  cwd: string
  signal: AbortSignal
  model: string
  effort: NativeReview['effort']
  content: string
}

export async function runNativeReview(
  params: NativeReview,
  deps: StructuredAgentModelCatalogDeps,
  cancel?: AbortSignal
): Promise<ReviewReceipt> {
  const timeout = AbortSignal.timeout(BLIND_REVIEW_TIMEOUT_MS)
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout
  try {
    signal.throwIfAborted()
    const { inputSha256, content } = serializeReview(params.packet)
    if (!deps.resolveAgentAccountHome) {
      throw new Error('Missing host account resolver.')
    }
    const account = await waitForPromiseWithSignal(
      deps.resolveAgentAccountHome(params.agent),
      signal
    )
    const home = requireLegacyAgentSessionAccountHome(account).path
    const environment = createStructuredAgentEnvironmentResolvers({ ...deps, prewarm: false })
    const cwd = await mkdtemp(join(tmpdir(), 'orca-review-'))
    try {
      const launch: ReviewLaunch = {
        deps,
        environment,
        home,
        cwd,
        signal,
        content,
        model: params.model,
        effort: params.effort
      }
      const review = {
        codex: reviewWithCodex,
        claude: reviewWithClaude,
        antigravity: reviewWithAntigravity
      }[params.agent]
      const report = await review(launch)
      signal.throwIfAborted()
      if (!report.trim() || Buffer.byteLength(report) > BLIND_REVIEW_BYTES) {
        throw new Error('Invalid review report.')
      }
      return { model: params.model, inputSha256, report }
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  } catch {
    // Neither a provider error nor a validation excerpt can cross the RPC boundary.
    throw new Error('Native review did not produce an isolated report.')
  }
}
