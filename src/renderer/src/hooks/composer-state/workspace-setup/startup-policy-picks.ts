import { createListenerSet } from '#shared/collections/listener-set'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getRepoSetupAgentStartupPolicy } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'

type UnsavedPick = { policy: SetupAgentStartupPolicy; tried: boolean }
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

/** The "wait for setup" picks that are not saved yet, by `getRepoRowIdentity`, for every composer of this app window. */
export class StartupPolicyPicks {
  private readonly picks = new Map<string, UnsavedPick>()
  private readonly running = new Map<string, RunningSave>()
  private readonly holders = new Set<ReadonlySet<string>>()
  private readonly listeners = createListenerSet()
  readonly subscribe = this.listeners.subscribe

  get(rowKey: string): SetupAgentStartupPolicy | undefined {
    return this.picks.get(rowKey)?.policy
  }

  /** Shows the pick and saves it once the row's running save has ended. */
  pick(rowKey: string, policy: SetupAgentStartupPolicy): Promise<boolean> {
    this.picks.set(rowKey, { policy, tried: false })
    this.listeners.notify()
    return this.save(rowKey, policy)
  }

  /** For Create: waits for the running save of the row's pick, or tries a refused one again. */
  async saveUnsaved(rowKey: string): Promise<boolean> {
    const policy = this.get(rowKey)
    return policy === undefined || this.save(rowKey, policy)
  }

  /** An open composer or a running Create keeps the refused picks of its rows until it lets go. */
  hold(rowKeys: ReadonlySet<string>): () => void {
    this.holders.add(rowKeys)
    return () => {
      this.holders.delete(rowKeys)
      this.dropSettled()
    }
  }

  /** A refused pick stays until its row holds that value or is gone, or nothing holds the pick. */
  readonly dropSettled = (): void => {
    for (const [rowKey, { policy, tried }] of this.picks) {
      const row = findRow(rowKey)
      const abandoned = tried && ![...this.holders].some((rowKeys) => rowKeys.has(rowKey))
      const settled = !row || getRepoSetupAgentStartupPolicy(row) === policy
      if (!this.running.has(rowKey) && (settled || abandoned)) {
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
    if (this.get(rowKey) !== policy) {
      return true
    }
    const saved = savePolicyToRow(rowKey, policy).finally(() => {
      this.running.delete(rowKey)
      if (this.get(rowKey) === policy) {
        this.picks.set(rowKey, { policy, tried: true })
      }
      this.dropSettled()
    })
    this.running.set(rowKey, { policy, saved })
    return saved
  }
}

export const startupPolicyPicks = new StartupPolicyPicks()
