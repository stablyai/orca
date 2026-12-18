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
  type ReviewAnswer,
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
import { reviewWithModel } from './model-review'
import { resolveReviewConnection } from './resolve-model-review'

export type ReviewLaunch = StructuredAgentModelCatalogContext & {
  home: string
  cwd: string
  signal: AbortSignal
  model: string
  effort: NativeReview['effort']
  content: string
}

async function review(
  { agent, model, effort }: NativeReview,
  deps: StructuredAgentModelCatalogDeps,
  signal: AbortSignal,
  content: string
): Promise<ReviewAnswer> {
  // Teams is a launcher for the Claude login. Never start the team wrapper
  // or give the reviewer a task directory or mailbox.
  const cli = agent === 'claude-agent-teams' ? 'claude' : agent
  if (cli !== 'codex' && cli !== 'claude' && cli !== 'antigravity') {
    const connection = await waitForPromiseWithSignal(
      resolveReviewConnection(cli, model, deps),
      signal
    )
    return reviewWithModel(connection, content, effort, signal)
  }
  if (!deps.resolveAgentAccountHome) {
    throw new Error('Missing host account resolver.')
  }
  const account = await waitForPromiseWithSignal(deps.resolveAgentAccountHome(cli), signal)
  const home = requireLegacyAgentSessionAccountHome(account).path
  const environment = createStructuredAgentEnvironmentResolvers({ ...deps, prewarm: false })
  const cwd = await mkdtemp(join(tmpdir(), 'orca-review-'))
  try {
    const launch = { deps, environment, home, cwd, signal, content, model, effort }
    if (cli === 'claude') {
      return await reviewWithClaude(launch)
    }
    const run = cli === 'codex' ? reviewWithCodex : reviewWithAntigravity
    return { model, report: await run(launch) }
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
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
    const { model, report } = await review(params, deps, signal, content)
    signal.throwIfAborted()
    if (!report.trim() || Buffer.byteLength(report) > BLIND_REVIEW_BYTES) {
      throw new Error('Invalid review report.')
    }
    return { requestedModel: params.model, model, inputSha256, report }
  } catch {
    // Neither a provider error nor a validation excerpt can cross the RPC boundary.
    throw new Error('Native review did not produce an isolated report.')
  }
}
