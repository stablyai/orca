import { remoteKey } from '../../../../packages/quibo/src/workers/worker-org'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  QuiboGithubRepositoryFactsSchema,
  type QuiboGithubRepositoryFacts
} from '../../../../shared/quibo/github-repository-facts'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '../../runtime/rpc/targets/runtime-client-target'
import type { QuiboApp } from './quibo-org-apps'

const READ_TIMEOUT = { timeoutMs: 12_000, background: true }

/** `owner/name` of the repository whose pull requests the app shows; null when it is not on github.com. */
export function appGithubRepository({ repo, location }: QuiboApp): string | null {
  // Why the checkout first: a fork is known there by its upstream, whose pull requests are listed.
  const key = remoteKey(repo?.gitRemoteIdentity?.remoteUrl ?? '') ?? location
  return /^github\.com\/([\w.-]+\/[\w.-]+)$/i.exec(key ?? '')?.[1] ?? null
}

/** Asks the computer that has the app's repository, else the selected one. */
export async function getAppGithubFacts(
  { repo }: QuiboApp,
  repository: string,
  selected: RuntimeClientTarget
): Promise<QuiboGithubRepositoryFacts> {
  const target = (repo && ipcOrRuntimeTargetForHostId(getRepoExecutionHostId(repo))) ?? selected
  const account = repo?.ghAccount
  try {
    return QuiboGithubRepositoryFactsSchema.parse(
      await callRuntimeRpc<unknown>(
        target,
        'quibo.getGithubRepositoryFacts',
        { repository, ...(account?.host === 'github.com' ? { ghAccount: account } : {}) },
        READ_TIMEOUT
      )
    )
  } catch (error) {
    return hasRuntimeRpcErrorCode(error, 'method_not_found')
      ? { status: 'needs-update' }
      : { status: 'unavailable' }
  }
}
