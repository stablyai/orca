import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { PLUGIN_GIT_MESSAGE_MAX_LENGTH } from '../../../../shared/plugins/workers/plugin-host-api-git'
import { bind } from './plugin-host-method-bind'
import { callGitOnWorkspace } from './plugin-git-host-router'
import { pluginGitHostDeps } from './plugin-git-host-deps'

const api = PLUGIN_HOST_API

/** Generation answers the message or the reason it has none; `canceled` marks a run the user stopped. */
type RuntimeGenerateCommitMessageAnswer =
  | { success: true; message: string }
  | { success: false; error: string; canceled?: boolean }

/**
 * The commit-message generation a worker may run: a read of the named repository's staged changes,
 * answered by the host that owns the workspace (plan DP-20261208-02 REQ-018).
 */
export const PLUGIN_GIT_GENERATION_HOST_HANDLERS = {
  'git.generateCommitMessage': bind(api['git.generateCommitMessage'], async (params, ctx) => {
    const answer = await callGitOnWorkspace<RuntimeGenerateCommitMessageAnswer>(
      pluginGitHostDeps(ctx),
      {
        workspaceId: params.workspaceId,
        repo: params.repo,
        method: 'git.generateCommitMessage',
        // Generation reads the named repository's index; a paired server without the capability
        // would summarize the root repository instead, so it is refused before any read.
        requireRepoPathSupport: true,
        ...(ctx.scope.signal ? { signal: ctx.scope.signal } : {})
      }
    )
    return answer.success
      ? {
          success: true as const,
          // The public result bounds the message at 4096; a longer generation is cut there rather
          // than failing the whole call on the schema.
          message: answer.message.slice(0, PLUGIN_GIT_MESSAGE_MAX_LENGTH)
        }
      : {
          success: false as const,
          error: answer.error,
          ...(answer.canceled === true ? { canceled: true } : {})
        }
  })
} satisfies Record<string, ReturnType<typeof bind>>
