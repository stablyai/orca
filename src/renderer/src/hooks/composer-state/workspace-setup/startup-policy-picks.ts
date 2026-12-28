import { createListenerSet } from '#shared/collections/listener-set'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getRepoSetupAgentStartupPolicy } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'

type Pick = { policy: SetupAgentStartupPolicy; saved: Promise<boolean> }

function findRow(rowKey: string): Repo | undefined {
  return useAppStore.getState().repos.find((repo) => getRepoRowIdentity(repo) === rowKey)
}

function isSettled(rowKey: string, policy: SetupAgentStartupPolicy): boolean {
  const row = findRow(rowKey)
  return !row || getRepoSetupAgentStartupPolicy(row) === policy
}

async function savePolicyToRow(rowKey: string, policy: SetupAgentStartupPolicy): Promise<boolean> {
  const row = findRow(rowKey)
  if (!row || isSettled(rowKey, policy)) {
    return true
  }
  return appStoreActions.updateRepo(
    row.id,
    { setupAgentStartupPolicy: policy },
    { hostId: getRepoExecutionHostId(row), expectedRepo: row }
  )
}

/** The "wait for setup" picks whose save runs or waits, by `getRepoRowIdentity`, for every composer of this app window. */
export class StartupPolicyPicks {
  private readonly picks = new Map<string, Pick>()
  private readonly running = new Map<string, Pick>()
  private readonly listeners = createListenerSet()
  readonly subscribe = this.listeners.subscribe

  get(rowKey: string): Pick | undefined {
    return this.picks.get(rowKey)
  }

  /** Shows the pick until its save ends, saved or refused. */
  pick(rowKey: string, policy: SetupAgentStartupPolicy): Promise<boolean> {
    const saved = this.save(rowKey, policy)
    this.picks.set(rowKey, { policy, saved })
    this.listeners.notify()
    return saved
  }

  /** For Create: whether the row's newest pick is saved, else the one Create was pressed with. */
  async settle(rowKey: string, pressedWith: Pick | undefined): Promise<boolean> {
    const pick = this.get(rowKey) ?? pressedWith
    return !pick || (await pick.saved) || isSettled(rowKey, pick.policy)
  }

  /** One save per row at a time: the same value shares its result, another value waits for its end. */
  private async save(rowKey: string, policy: SetupAgentStartupPolicy): Promise<boolean> {
    const running = this.running.get(rowKey)
    if (running) {
      const saved = await running.saved
      if (running.policy === policy) {
        return saved
      }
      // Replaced by a newer pick, which has its own save.
      return this.get(rowKey)?.policy !== policy || this.save(rowKey, policy)
    }
    const saved = savePolicyToRow(rowKey, policy)
      .catch(() => false)
      .finally(() => {
        this.running.delete(rowKey)
        if (this.get(rowKey)?.policy === policy) {
          this.picks.delete(rowKey)
          this.listeners.notify()
        }
      })
    this.running.set(rowKey, { policy, saved })
    return saved
  }
}

export const startupPolicyPicks = new StartupPolicyPicks()
