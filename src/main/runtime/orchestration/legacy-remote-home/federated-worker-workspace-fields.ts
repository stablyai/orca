import type { FederatedWorkerStartRequest } from './federated-worker-start-request'

export function federatedWorkerWorkspaceFields(
  params: FederatedWorkerStartRequest['params'],
  createsWorktree: boolean,
  creationSetupSource: string
) {
  return {
    name: params.name,
    repo: params.repo,
    baseBranch: params.baseBranch,
    displayName: params.displayName,
    ...(params.displayName !== undefined ? { displayNameKind: 'user' as const } : {}),
    comment: params.comment,
    setup: createsWorktree ? params.setup : undefined,
    setupSource: createsWorktree ? creationSetupSource : undefined,
    terminal: params.terminal,
    agent: params.agent
  }
}
