import {
  readWorktreeMetaForHost,
  worktreeRowTarget
} from '../../../persistence/host-qualified-worktree-meta'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeLinearCommandPorts } from './runtime-linear-command-base'
import type { RuntimeLinearCommands } from './runtime-linear-commands'

export type RuntimeLinearCommandsHost = Pick<
  RuntimeLinearCommandPorts,
  'showTerminal' | 'resolveWorkspaceSelector' | 'listResolvedWorktrees' | 'emitClientEvent'
> & { getStore(): RuntimeStore | null }

export class RuntimeLinearCommandsLoader {
  private loading: Promise<RuntimeLinearCommands> | null = null

  constructor(private readonly host: RuntimeLinearCommandsHost) {}

  load(): Promise<RuntimeLinearCommands> {
    this.loading ??= import('./runtime-linear-commands')
      .then(({ createRuntimeLinearCommands }) =>
        createRuntimeLinearCommands({
          ...this.host,
          runtimeAvailable: () => this.host.getStore() !== null,
          setWorktreeMeta: (worktree, meta) => {
            const store = this.host.getStore()!
            const target = worktreeRowTarget(store, worktree)
            const current = target && readWorktreeMetaForHost(store, target.id, target.hostId)
            // A relink (issue, workspace or organization) that landed during the async lookup wins.
            if (
              target &&
              current &&
              current.linkedLinearIssue === worktree.linkedLinearIssue &&
              (current.linkedLinearIssueWorkspaceId ?? null) ===
                (worktree.linkedLinearIssueWorkspaceId ?? null) &&
              (current.linkedLinearIssueOrganizationUrlKey ?? null) ===
                (worktree.linkedLinearIssueOrganizationUrlKey ?? null)
            ) {
              store.setWorktreeMeta(target, meta)
            }
          }
        })
      )
      .catch((error: unknown) => {
        this.loading = null
        throw error
      })
    return this.loading
  }
}
