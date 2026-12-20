import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import { requireReachableGitRoute } from '../providers/execution-host-provider-dispatch'
import { localGitRuntimeDistro } from '../git/command-runner/host-routing/local-git-runtime-route'
import { assertWslUncPathRunning, wslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'
import { runProcess } from '@orca/process-host'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'

import { buildWslExecArgs } from '../../shared/shell/wsl/wsl-login-shell-command'
import { resolveWslExecutablePathAsync } from '../wsl/execution/wsl-executable-path'
import { resolveWslInteropSpawnCwdAsync } from '../wsl/execution/wsl-interop-spawn-directory'
import { withConfiguredProxyEnv } from '../network/configured-proxy-child-env'
import type { HostedReviewExecutionOptions } from '../source-control/hosted-review-git-options'

export type GitCodeRequestContext = HostedReviewExecutionOptions & {
  repoPath?: string
  executionHostId?: ExecutionHostId
}

type GitCodeCreatePullRequest = {
  title: string
  head: string
  base: string
  body: string
  draft: boolean
  fork_path?: string
}

export async function gitCodeRequest(
  path: string,
  body?: GitCodeCreatePullRequest,
  context: GitCodeRequestContext = {}
): Promise<unknown> {
  requireReachableGitRoute(context.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  const args = ['api', path, ...(body ? ['--method', 'POST', '--input', '-'] : [])]
  const env = { ...withConfiguredProxyEnv(process.env), GC_HOST: 'gitcode.com' }
  const repoPath = context.repoPath ?? ''
  const distro = wslDistroForPath(
    repoPath,
    context.localGitExecOptions?.wslDistro ?? localGitRuntimeDistro(repoPath)
  )
  if (distro && !body && context.localGitExecOptions?.admissionTier !== 'interactive') {
    await assertWslUncPathRunning(repoPath, distro)
  }
  const result = await runProcess({
    program: distro ? await resolveWslExecutablePathAsync() : 'gc',
    args: distro
      ? buildWslExecArgs(distro, ['/usr/bin/env', 'GC_HOST=gitcode.com', 'gc', ...args])
      : args,
    cwd: distro ? await resolveWslInteropSpawnCwdAsync() : undefined,
    env,
    input: body ? JSON.stringify(body) : undefined,
    timeoutMs: body ? 60000 : 15000,
    maxOutputBytes: 16 * 1024 * 1024
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    const status =
      result.code === 4
        ? 401
        : Number(
            `${result.stderr}\n${result.stdout}`.match(
              /\b(?:HTTP\s+|status(?: code)?[:= ]+)([45]\d\d)\b/i
            )?.[1]
          ) || null
    throw new HostedReviewApiRequestError('GitCode CLI request failed', {
      status,
      unconfirmed: Boolean(body && !status)
    })
  }
  try {
    return JSON.parse(result.stdout)
  } catch {
    throw new HostedReviewApiRequestError('Invalid GitCode response', {
      unconfirmed: Boolean(body)
    })
  }
}
