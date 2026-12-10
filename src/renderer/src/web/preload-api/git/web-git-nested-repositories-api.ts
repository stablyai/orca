import { translate } from '@/i18n/i18n'

function nestedRepositoriesUnavailable(): never {
  throw new Error(
    translate(
      'auto.web.web.preload.api.nestedRepositoriesUnavailable',
      'Nested repository status is unavailable in the web client.'
    )
  )
}

/** Discovery walks a local worktree; the web client only reaches a runtime host. */
export function createWebGitNestedRepositoriesApi() {
  return {
    nestedStatuses: async () => nestedRepositoriesUnavailable(),
    nestedDiff: async () => nestedRepositoriesUnavailable(),
    nestedIndex: async () => nestedRepositoriesUnavailable(),
    nestedCommit: async () => nestedRepositoriesUnavailable(),
    nestedResolveConflict: async () => nestedRepositoriesUnavailable(),
    nestedPush: async () => nestedRepositoriesUnavailable(),
    nestedGenerateCommitMessage: async () => nestedRepositoriesUnavailable(),
    nestedCancelGenerateCommitMessage: async () => nestedRepositoriesUnavailable()
  }
}
