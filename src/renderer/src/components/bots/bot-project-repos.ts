import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import { getSettingsProjectNameSuffixes } from '../settings/navigation/settings-checkout-list'

/** The machine holding a checkout; `sshEnvironmentId` is set when a paired server reaches it over SSH. */
export type BotProjectRepoMachine = {
  hostId: ExecutionHostId
  sshEnvironmentId: string | null
}

export function botProjectRepoMachine(repo: Repo): BotProjectRepoMachine {
  const hostId = getRepoExecutionHostId(repo)
  const owner = parseExecutionHostId(hostId)
  const connectionId = repo.connectionId?.trim()
  return owner?.kind === 'runtime' && connectionId
    ? { hostId: toSshExecutionHostId(connectionId), sshEnvironmentId: owner.environmentId }
    : { hostId, sshEnvironmentId: null }
}

export function countBotProjectRepos(repos: readonly Repo[]): {
  repoCount: number
  machineCount: number
} {
  const machines = repos.map(botProjectRepoMachine)
  return {
    repoCount: new Set(repos.map(getProjectIdentityKey)).size,
    machineCount: new Set(
      machines.map(({ hostId, sshEnvironmentId }) => JSON.stringify([hostId, sshEnvironmentId]))
    ).size
  }
}

/** One label per checkout, naming its machine, or its folder when one machine holds several. */
export function botProjectRepoLabels(
  repos: readonly Repo[],
  machineLabels: readonly string[]
): { key: string; label: string }[] {
  // Two machines can register the same repo id, even a server and its nested SSH host.
  const entries = repos.map((repo, index) => ({
    id: `${getRepoRowIdentity(repo)}\0${repo.id}`,
    title: repo.displayName,
    setup: repo,
    host: machineLabels[index] ?? ''
  }))
  const suffixes =
    entries.length > 1 ? getSettingsProjectNameSuffixes(entries) : new Map<string, string>()
  return entries.map(({ id, title }) => {
    const suffix = suffixes.get(id)
    return { key: id, label: suffix ? `${title} · ${suffix}` : title }
  })
}
