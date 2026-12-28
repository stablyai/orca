import { createListenerSet } from '#shared/collections/listener-set'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getRepoSetupAgentStartupPolicy } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'

type RunningSave = { policy: SetupAgentStartupPolicy; saved: Promise<boolean> }

function findRow(rowKey: string): Repo | undefined {
  return useAppStore.getState().repos.find((repo) => getRepoRowIdentity(repo) === rowKey)
}

async function savePolicyToRow(rowKey: string, policy: SetupAgentStartupPolicy): Promise<boolean> {
  const row = findRow(rowKey)
  if (!row || getRepoSetupAgentStartupPolicy(row) === policy) {
    return true
  }
  return appStoreActions.updateRepo(
    row.id,
    { setupAgentStartupPolicy: policy },
    { hostId: getRepoExecutionHostId(row), expectedRepo: row }
  )
}

/** Each row's newest pick in any composer: a closed one whose Create still runs must not save an older pick. */
const newestPicks = new Map<string, SetupAgentStartupPolicy>()

/** One composer's "wait for setup" picks that are not saved yet, by `getRepoRowIdentity`. */
export class StartupPolicyPicks {
  private readonly picks = new Map<string, SetupAgentStartupPolicy>()
  private readonly running = new Map<string, RunningSave>()
  private readonly listeners = createListenerSet()
  readonly subscribe = this.listeners.subscribe

  get(rowKey: string): SetupAgentStartupPolicy | undefined {
    return this.picks.get(rowKey)
  }

  /** Shows the pick and saves it once the row's running save has ended. */
  pick(rowKey: string, policy: SetupAgentStartupPolicy): Promise<boolean> {
    this.picks.set(rowKey, policy)
    newestPicks.set(rowKey, policy)
    this.listeners.notify()
    return this.save(rowKey, policy)
  }

  /** For Create: waits for the running save of the row's pick, or tries a refused one again. */
  async saveUnsaved(rowKey: string): Promise<boolean> {
    const policy = this.picks.get(rowKey)
    return policy === undefined || this.save(rowKey, policy)
  }

  /** A refused pick stays until its row holds that value, from here or elsewhere, or is gone. */
  readonly dropSettled = (): void => {
    for (const [rowKey, policy] of this.picks) {
      const row = findRow(rowKey)
      if (!this.running.has(rowKey) && (!row || getRepoSetupAgentStartupPolicy(row) === policy)) {
        this.picks.delete(rowKey)
        this.listeners.notify()
      }
    }
  }

  /** One save per row at a time: the same value shares its result, another value waits for its end. */
  private async save(rowKey: string, policy: SetupAgentStartupPolicy): Promise<boolean> {
    const running = this.running.get(rowKey)
    if (running) {
      const saved = await running.saved
      return running.policy === policy ? saved : this.save(rowKey, policy)
    }
    // Replaced by a newer pick, which has its own save.
    if (newestPicks.get(rowKey) !== policy) {
      return true
    }
    const saved = savePolicyToRow(rowKey, policy).finally(() => {
      this.running.delete(rowKey)
      this.dropSettled()
    })
    this.running.set(rowKey, { policy, saved })
    return saved
  }
}
