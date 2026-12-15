import type { GitPushTarget } from '../../../../src/shared/worktree/types'

// The requests whose remote the host picks from `pushTarget`, as desktop's runtime-git-sync-client sends them.
const PUSH_TARGETED_GIT_METHODS: ReadonlySet<string> = new Set([
  'git.push',
  'git.pull',
  'git.fetch',
  'git.fastForward',
  'git.upstreamStatus'
])

export type MobileGitRequestPorts<Reply> = {
  send: (method: string, params: Record<string, unknown>) => Promise<Reply>
  /** The workspace's saved push target; null when it has none or the host can't say. */
  readPushTarget: () => Promise<GitPushTarget | null>
}

/** Why: a fork-PR workspace saves its fork only in metadata and the host adds that remote on the
 *  first targeted request; without `pushTarget` a push publishes a new branch on origin instead. */
export async function sendMobileGitRequest<Reply>(
  ports: MobileGitRequestPorts<Reply>,
  worktreeId: string,
  method: string,
  params?: Record<string, unknown>
): Promise<Reply> {
  const pushTarget =
    PUSH_TARGETED_GIT_METHODS.has(method) && params?.pushTarget === undefined
      ? await ports.readPushTarget().catch(() => null)
      : null
  return await ports.send(method, {
    worktree: `id:${worktreeId}`,
    ...params,
    ...(pushTarget ? { pushTarget } : {})
  })
}
