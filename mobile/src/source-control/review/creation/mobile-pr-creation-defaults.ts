import { getRepoIdFromWorktreeId } from '../../../../../src/shared/worktree/id'
import { normalizeRepoSourceControlAiOverrides } from '../../../../../src/shared/source-control/ai/settings/source-control-ai-repo-settings'
import { nativeChatRepoListRead } from '../../../session/agent-launch/mobile-runtime-repo-operations'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import type { MobileHostedReviewPrefill } from './mobile-hosted-review-service'
import { sourceControlSettingsRead } from '../../settings/mobile-source-control-settings-operations'

export type MobilePrCreationDefaults = { draft: boolean; useTemplate: boolean }

// Older hosts report project choices only on the repository list.
async function readLegacyProject(client: UnvalidatedRpcRequestPort, worktreeId: string) {
  const repos = await nativeChatRepoListRead
    .request(client, { deferInlineIcons: true }, { timeoutMs: 30_000 })
    .then(nativeChatRepoListRead.interpret)
    .catch(() => null)
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repo = repos?.accepted ? repos.value.find((row) => row.id === repoId) : undefined
  return normalizeRepoSourceControlAiOverrides(repo?.sourceControlAi)?.prCreationDefaults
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
  const { projectDefaults } = await prefill
  const project = projectDefaults ?? (await readLegacyProject(client, worktreeId))
  const settings = await settingsRead
  const host = settings?.accepted ? settings.value : null
  return {
    draft: project?.draft ?? host?.prDraftByDefault ?? false,
    useTemplate: project?.useTemplate ?? host?.prUsesTemplate ?? false
  }
}
