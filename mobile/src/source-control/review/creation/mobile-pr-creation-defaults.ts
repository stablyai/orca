import { withTimeout } from '../../../../../src/shared/concurrency/promise-timeout-fallback'
import { getRepoIdFromWorktreeId } from '../../../../../src/shared/worktree/id'
import { normalizeRepoSourceControlAiOverrides } from '../../../../../src/shared/source-control/ai/settings/source-control-ai-repo-settings'
import { nativeChatRepoListRead } from '../../../session/agent-launch/mobile-runtime-repo-operations'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import type { MobileHostedReviewPrefill } from './mobile-hosted-review-service'
import { sourceControlSettingsRead } from '../../settings/mobile-source-control-settings-operations'

export type MobilePrCreationDefaults = { draft: boolean; useTemplate: boolean }

// Older hosts report project choices only on the repository list.
async function readProjectDefaults(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  prefill: Promise<MobileHostedReviewPrefill>
) {
  // Give a fast host time to skip the list without serializing two slow requests.
  const early = await withTimeout(prefill, 250, null)
  if (early?.projectDefaults) {
    return early.projectDefaults
  }
  const pending = nativeChatRepoListRead
    .request(
      client,
      { deferInlineIcons: true },
      // An interrupted prefill needs a bounded retry. Pending reads share the initial connection wait.
      early?.reviewLookupOutcome === 'unavailable'
        ? { timeoutMs: 30_000, budgetSpansConnect: true }
        : undefined
    )
    .catch(() => null)
  const { projectDefaults } = await prefill
  if (projectDefaults) {
    return projectDefaults
  }
  const reply = await pending
  if (!reply) {
    return undefined
  }
  try {
    const repos = nativeChatRepoListRead.interpret(reply)
    const repoId = getRepoIdFromWorktreeId(worktreeId)
    const repo = repos.accepted ? repos.value.find((row) => row.id === repoId) : undefined
    return normalizeRepoSourceControlAiOverrides(repo?.sourceControlAi)?.prCreationDefaults
  } catch {
    return undefined
  }
}

/** Project settings take precedence over the paired desktop's defaults. */
export async function readMobilePrCreationDefaults(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  prefill: Promise<MobileHostedReviewPrefill>
): Promise<MobilePrCreationDefaults> {
  const settingsRead = sourceControlSettingsRead
    .request(client)
    .then(sourceControlSettingsRead.interpret)
    .catch(() => null)
  const project = await readProjectDefaults(client, worktreeId, prefill)
  const settings = await settingsRead
  const host = settings?.accepted ? settings.value : null
  return {
    draft: project?.draft ?? host?.prDraftByDefault ?? false,
    useTemplate: project?.useTemplate ?? host?.prUsesTemplate ?? false
  }
}
