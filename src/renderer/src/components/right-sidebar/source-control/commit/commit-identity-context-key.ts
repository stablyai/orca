import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'

export function commitIdentityContextKey(context: RuntimeGitContext): string {
  return [
    context.target.kind,
    context.target.kind === 'environment' ? context.target.environmentId : '',
    context.connectionId ?? '',
    context.worktreeId ?? '',
    context.worktreePath
  ].join('\0')
}
