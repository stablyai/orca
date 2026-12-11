import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  resolveDefaultBaseRefWithLocalGit,
  type LocalDefaultBaseRefGitOptions
} from '../git/refs/resolution/repo-default-base-ref'
import { resolveWorktreeCreateBase } from '../workspaces/creation/worktree-create-base'
import { resolveWorktreeAddBaseRef } from '../../shared/worktree/base-refs/base-ref'

const COMMIT_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const REMOTE_REFS_PREFIX = 'refs/remotes/'

const PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS = 15_000

type UnsupportedFetchMapping = { unsupportedFetchMapping: true }

export async function resolveProvisionedRootSource(
  gitOptions: LocalDefaultBaseRefGitOptions & { signal?: AbortSignal },
  repoWorktreeBaseRef: string | undefined,
  requestedRef?: string,
  pinRemote = false
): Promise<{ ref: string; head: string; remoteUrl?: string } | UnsupportedFetchMapping | null> {
  const resolveHead = async (ref: string): Promise<string | null> => {
    try {
      const { stdout } = await gitExecFileAsync(
        ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
        { ...gitOptions, timeout: PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS }
      )
      return stdout.trim() || null
    } catch {
      return null
    }
  }
  const ref = await resolveWorktreeCreateBase({
    requestedBaseBranch: requestedRef?.trim() || undefined,
    repoWorktreeBaseRef,
    resolveDefaultBaseRef: () => resolveDefaultBaseRefWithLocalGit(gitOptions),
    isBaseUsable: async (candidate) => Boolean(await resolveHead(candidate))
  })
  if (!ref) {
    return null
  }
  const qualify = () =>
    resolveWorktreeAddBaseRef(ref, (candidate) => resolveHead(candidate).then(Boolean))
  const pinnedRef = pinRemote ? await qualify() : undefined
  const head = await resolveHead(pinnedRef ?? ref)
  if (!head || (pinRemote && !COMMIT_OID.test(head))) {
    return null
  }
  const remoteSource = await resolveRemoteSource(
    pinnedRef ?? (await qualify()),
    gitOptions,
    pinRemote
  )
  if (remoteSource && 'unsupportedFetchMapping' in remoteSource) {
    return remoteSource
  }
  return remoteSource ? { ...remoteSource, head } : pinRemote ? null : { ref, head }
}

async function resolveRemoteSource(
  qualified: string,
  gitOptions: { cwd: string; wslDistro?: string; signal?: AbortSignal },
  pinRemote: boolean
): Promise<{ ref: string; remoteUrl: string } | UnsupportedFetchMapping | null> {
  if (!qualified.startsWith(REMOTE_REFS_PREFIX)) {
    return null
  }
  try {
    const { stdout } = await gitExecFileAsync(['remote'], {
      ...gitOptions,
      timeout: PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS
    })
    const shortRef = qualified.slice(REMOTE_REFS_PREFIX.length)
    const remote = stdout
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .filter((entry) => shortRef.startsWith(`${entry}/`))
      .sort((left, right) => right.length - left.length)[0]
    const branch = remote ? shortRef.slice(remote.length + 1) : ''
    if (!remote || !branch || (pinRemote && branch === 'HEAD')) {
      return null
    }
    if (pinRemote) {
      const { stdout: fetch } = await gitExecFileAsync(
        ['config', '--local', '--get-all', `remote.${remote}.fetch`],
        {
          ...gitOptions,
          timeout: PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS
        }
      )
      if (fetch.trim().replace(/^\+/, '') !== `refs/heads/*:${REMOTE_REFS_PREFIX}${remote}/*`) {
        return { unsupportedFetchMapping: true }
      }
    }
    const { stdout: remoteUrl } = await gitExecFileAsync(['remote', 'get-url', remote], {
      ...gitOptions,
      timeout: PROVISIONED_ROOT_SOURCE_REF_TIMEOUT_MS
    })
    return remoteUrl.trim() ? { ref: `refs/heads/${branch}`, remoteUrl: remoteUrl.trim() } : null
  } catch {
    return null
  }
}
