import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { splitWorktreeId } from '../../../shared/worktree/id'

const MAX_RECOVERY_GENERATIONS = 512

export type SshRelayRecoveryHost = {
  getRepos(): readonly Repo[]
  listSessionWorktreeIds(): readonly string[]
  hydrateRuntimeOwnedTabs(worktreeId: string): void
  refreshPtyRecords(): Promise<unknown>
  publishTabs(worktreeId: string): void
  refreshRestoredOrchestrationAuthority(targetId: string): Promise<unknown>
  reconcileLegacyWorkerTerminals(targetId: string): Promise<unknown>
}

/** Republishes an SSH host's session tabs and legacy workers once its relay is back; a newer connection change wins. */
export class SshRelayRecovery {
  private generationSequence = 0
  private readonly generationByTargetId = new Map<string, number>()

  constructor(private readonly host: SshRelayRecoveryHost) {}

  start(targetId: string): void {
    const generation = this.supersede(targetId)
    const publish = async (): Promise<void> => {
      try {
        await this.publishRecoveredTabs(targetId, generation)
      } catch (error) {
        if (this.generationByTargetId.get(targetId) === generation) {
          console.warn('[runtime] failed to publish recovered SSH session tabs', {
            targetId,
            error
          })
        }
      }
    }
    const initialPublication = publish()
    void initialPublication
    void this.host
      .refreshRestoredOrchestrationAuthority(targetId)
      .then(() => this.host.reconcileLegacyWorkerTerminals(targetId))
      .then(async () => {
        await initialPublication
        await publish()
      })
      .catch((error) => {
        if (this.generationByTargetId.get(targetId) !== generation) {
          return
        }
        console.warn('[orchestration] legacy worker reconcile failed on relay ready', {
          targetId,
          error
        })
      })
  }

  supersede(targetId: string): number {
    const generation = ++this.generationSequence
    this.generationByTargetId.set(targetId, generation)
    while (this.generationByTargetId.size > MAX_RECOVERY_GENERATIONS) {
      const oldest = this.generationByTargetId.keys().next()
      if (oldest.done) {
        break
      }
      this.generationByTargetId.delete(oldest.value)
    }
    return generation
  }

  private async publishRecoveredTabs(targetId: string, generation: number): Promise<void> {
    const repoIds = new Set(
      this.host
        .getRepos()
        .filter((repo) => getRepoRoutingConnectionId(repo) === targetId)
        .map((repo) => repo.id)
    )
    if (repoIds.size === 0) {
      return
    }
    const worktreeIds = new Set<string>()
    for (const worktreeId of this.host.listSessionWorktreeIds()) {
      const parsed = splitWorktreeId(worktreeId)
      if (parsed && repoIds.has(parsed.repoId)) {
        worktreeIds.add(worktreeId)
      }
    }
    if (worktreeIds.size === 0) {
      return
    }

    // Rebuild hub-owned panes after PTY reattach, before paired clients consume connected.
    for (const worktreeId of worktreeIds) {
      this.host.hydrateRuntimeOwnedTabs(worktreeId)
    }
    await this.host.refreshPtyRecords()
    if (this.generationByTargetId.get(targetId) !== generation) {
      return
    }
    for (const worktreeId of worktreeIds) {
      this.host.publishTabs(worktreeId)
    }
  }
}
