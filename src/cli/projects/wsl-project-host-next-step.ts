import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { readWslProjectNeedsHostRefusal } from '../../shared/remote-runtime/wsl-hosts/wsl-project-needs-host-refusal'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { attachCliErrorData } from '../workspaces/worktree-setup-decision-recovery'

/** Names the command that adds the folder on its distro's saved host; nothing is started. */
export async function withWslProjectHostNextStep(
  error: unknown,
  client: Pick<RuntimeClient, 'isRemote' | 'userDataPath'>
): Promise<unknown> {
  const refusal =
    error instanceof RuntimeClientError && !client.isRemote
      ? readWslProjectNeedsHostRefusal(error.data)
      : null
  if (!(error instanceof RuntimeClientError) || !refusal) {
    return error
  }
  const environments = await listEnvironments(client.userDataPath).catch(() => [])
  const host = environments.find(
    ({ orcadDeployment }) =>
      orcadDeployment?.kind === 'wsl' &&
      orcadDeployment.distro.toLowerCase() === refusal.distro.toLowerCase()
  )
  return host
    ? attachCliErrorData(error, {
        ...refusal,
        nextSteps: [
          `orca repo add --path ${quoteCliCommandArgument(refusal.linuxPath)} --environment ${quoteCliCommandArgument(host.name)}`
        ]
      })
    : error
}
