import { createListenerSet } from '#shared/collections/listener-set'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getRepoSetupAgentStartupPolicy } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'

type StartupPolicyPick = { policy: SetupAgentStartupPolicy; saving: Promise<boolean> | null }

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
const newestPicks = new Map<string, StartupPolicyPick>()

/** One composer's "wait for setup" picks that are not saved yet, by `getRepoRowIdentity`. */
export class StartupPolicyPicks {
  private readonly picks = new Map<string, StartupPolicyPick>()
  private readonly listeners = createListenerSet()
  readonly subscribe = this.listeners.subscribe

  get(rowKey: string): SetupAgentStartupPolicy | undefined {
    return this.picks.get(rowKey)?.policy
  }

  /** Shows the pick and saves it once the row's earlier save has ended. */
  pick(rowKey: string, policy: SetupAgentStartupPolicy): Promise<boolean> {
    const earlierSave = this.picks.get(rowKey)?.saving
    const pick: StartupPolicyPick = { policy, saving: null }
    this.picks.set(rowKey, pick)
    newestPicks.set(rowKey, pick)
    this.listeners.notify()
    return this.save(rowKey, pick, earlierSave)
  }

  /** Holds on to the pick shown now; the result waits for its running save, or saves again if that was refused before. */
  pinPick(rowKey: string): () => Promise<boolean> {
    const pick = this.picks.get(rowKey)
    return async () => {
      if (pick && this.picks.get(rowKey) === pick) {
        return pick.saving ?? this.save(rowKey, pick)
      }
      // Saved, or replaced by a newer pick, which has its own save.
      await pick?.saving
      return true
    }
  }

  /** A refused pick stays until its row holds that value, from here or elsewhere, or is gone. */
  readonly dropSettled = (): void => {
    for (const [rowKey, { policy, saving }] of this.picks) {
      const row = findRow(rowKey)
      if (!saving && (!row || getRepoSetupAgentStartupPolicy(row) === policy)) {
        this.picks.delete(rowKey)
        this.listeners.notify()
      }
    }
  }

  private save(
    rowKey: string,
    pick: StartupPolicyPick,
    earlierSave?: Promise<boolean> | null
  ): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      await earlierSave
      // A newer pick has its own save.
      if (newestPicks.get(rowKey) !== pick) {
        return true
      }
      const saved = await savePolicyToRow(rowKey, pick.policy)
      pick.saving = null
      this.dropSettled()
      return saved
    }
    pick.saving = run()
    return pick.saving
  }
}
