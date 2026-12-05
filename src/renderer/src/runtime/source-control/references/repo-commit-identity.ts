import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import type {
  RepoCommitIdentity,
  RepoCommitIdentityValues,
  SetRepoCommitIdentityResult
} from '../../../../../shared/git/identity/repo-commit-identity'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../../rpc/targets/runtime-client-target'

export type { RepoCommitIdentity } from '../../../../../shared/git/identity/repo-commit-identity'

async function requestRepoCommitIdentity<Result>(
  repo: Repo,
  method: 'repo.commitIdentity' | 'repo.setCommitIdentity',
  edit?: { identity: { name: string; email: string } | null; expected: RepoCommitIdentityValues }
): Promise<Result> {
  const hostId = getRepoExecutionHostId(repo)
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (!target) {
    throw new Error(
      translate('settings.commitIdentity.hostUnresolved', 'The project host could not be found.')
    )
  }
  if (getRepoSshConnectionId(repo)) {
    throw new Error(
      translate(
        'settings.commitIdentity.connectServer',
        'Connect to the Orca server that hosts this repository to configure its Git commit identity.'
      )
    )
  }
  try {
    return await callRuntimeRpc<Result>(
      target,
      method,
      { repo: `id:${repo.id}`, repoHostId: LOCAL_EXECUTION_HOST_ID, ...edit },
      { timeoutMs: 15_000, background: !edit }
    )
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      throw new Error(
        translate(
          'settings.commitIdentity.updateServer',
          'Update Orca on this project’s server to configure its Git commit identity.'
        )
      )
    }
    throw error
  }
}

export function readRepoCommitIdentity(repo: Repo): Promise<RepoCommitIdentity> {
  return requestRepoCommitIdentity<RepoCommitIdentity>(repo, 'repo.commitIdentity')
}

export function writeRepoCommitIdentity(
  repo: Repo,
  identity: { name: string; email: string } | null,
  expected: RepoCommitIdentityValues
): Promise<SetRepoCommitIdentityResult> {
  return requestRepoCommitIdentity<SetRepoCommitIdentityResult>(repo, 'repo.setCommitIdentity', {
    identity,
    expected
  })
}
