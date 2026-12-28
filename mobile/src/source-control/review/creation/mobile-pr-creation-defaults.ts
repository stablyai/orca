import { getRepoIdFromWorktreeId } from '../../../../../src/shared/worktree/id'
import { normalizeRepoSourceControlAiOverrides } from '../../../../../src/shared/source-control/ai/settings/source-control-ai-repo-settings'
import { nativeChatRepoListRead } from '../../../session/agent-launch/mobile-runtime-repo-operations'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { sourceControlSettingsRead } from '../../settings/mobile-source-control-settings-operations'

export type MobilePrCreationDefaults = { draft: boolean; useTemplate: boolean }

/** The project's own choice, else the host's setting; what can't be read is off. */
export async function readMobilePrCreationDefaults(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string
): Promise<MobilePrCreationDefaults> {
  const [settings, repos] = await Promise.all([
    sourceControlSettingsRead
      .request(client)
      .then(sourceControlSettingsRead.interpret)
      .catch(() => null),
    nativeChatRepoListRead
      .request(client, { deferInlineIcons: true })
      .then(nativeChatRepoListRead.interpret)
      .catch(() => null)
  ])
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repo = repos?.accepted ? repos.value.find((row) => row.id === repoId) : undefined
  const project = normalizeRepoSourceControlAiOverrides(repo?.sourceControlAi)?.prCreationDefaults
  const host = settings?.accepted ? settings.value : null
  return {
    draft: project?.draft ?? host?.prDraftByDefault ?? false,
    useTemplate: project?.useTemplate ?? host?.prUsesTemplate ?? false
  }
}
