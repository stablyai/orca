import { ORCAD_MIGRATION_BLOB_KIND_CONTRACTS } from '../../../../shared/orcad-migration/orcad-migration-blob-transfer'
import type { OrcadMigrationManifest } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { resolveTerminalWorkspacePath } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { getHistoryRoot } from '../../../pty/history/terminal-history-paths'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import type { OrcadCommitDurability } from '../catalog-commit/orcad-commit-durability'
import { findOrcadMigrationImportReceipt } from '../catalog-commit/orcad-catalog-receipt-ledger'
import {
  installOrcadMigrationReceivedBlobs,
  installOrcadMigrationReceivedTerminalHistory,
  type OrcadMigrationBlobInstall
} from './orcad-migration-blob-installers'
import { listOrcadMigrationReceivedBlobNames } from './orcad-migration-blob-staging'
import {
  orcadMigrationStagingKey,
  type OrcadMigrationRequestIdentity
} from './orcad-migration-staged-file'

type OrcadMigrationBlobInstallRuntime = Pick<
  StoreRuntimeState,
  'state' | 'orcadMigrationBlobRoot' | 'orcadTerminalRestoreHints' | 'paneShellPath'
>

type ClockOptions = { now?: () => Date }
type InstallOptions = ClockOptions & {
  /** Defer history installation while shells run in its worktree. */
  worktreeHasLiveShells?: (worktreeId: string) => boolean
}

export class OrcadMigrationBlobInstallPersistence {
  /** One terminal-history install at a time, so two never race on a blob; it never rejects. */
  private terminalHistoryInstalls: Promise<void> = Promise.resolve()

  /** Worktrees whose shell history waits until their shells end. */
  private readonly deferredShellHistoryWorktreeIds = new Set<string>()

  /** Migrations queued but not started: a repeated trigger (state polls) adds no second install. */
  private readonly queuedTerminalHistory = new Set<string>()

  constructor(
    private readonly runtime: OrcadMigrationBlobInstallRuntime,
    private readonly commits: OrcadCommitDurability
  ) {}

  /** Settles once every terminal-history install queued so far has finished or failed. */
  whenOrcadMigrationTerminalHistoryInstalled(): Promise<void> {
    return this.terminalHistoryInstalls
  }

  /** Wait for durable commit or a restart could lose both the catalog and its consumed blobs. */
  installOrcadMigrationReceivedBlobs(
    manifest: OrcadMigrationManifest,
    options: InstallOptions = {}
  ): void {
    const receipt = findOrcadMigrationImportReceipt(this.runtime.state, manifest)
    if (receipt?.manifestSha256 !== manifest.manifestSha256) {
      return
    }
    this.installCommitted(manifest, options)
  }

  /** Recover interrupted installs; disk-loaded receipts already prove durability. */
  installPendingOrcadMigrationReceivedBlobs(options: InstallOptions = {}): void {
    const { runtime } = this
    for (const receipt of [
      ...(runtime.state.orcadMigrationImportReceipts ?? []),
      ...(runtime.state.orcadMigrationEvictedReceipts ?? [])
    ]) {
      try {
        this.installCommitted(receipt, options)
      } catch (error) {
        console.error(
          `[orcad-migration] installing received blobs for ${receipt.migrationId} failed:`,
          error
        )
      }
    }
  }

  /** Only the runtime installs pending shell history. */
  hasPendingOrcadMigrationShellHistory(): boolean {
    const { runtime } = this
    return [
      ...(runtime.state.orcadMigrationImportReceipts ?? []),
      ...(runtime.state.orcadMigrationEvictedReceipts ?? [])
    ].some((receipt) =>
      listOrcadMigrationReceivedBlobNames(
        runtime.orcadMigrationBlobRoot,
        receipt,
        'shell-history'
      ).some((key) => ORCAD_MIGRATION_BLOB_KIND_CONTRACTS['shell-history'].key.test(key))
    )
  }

  installDeferredOrcadMigrationShellHistory(
    worktreeId: string,
    options: InstallOptions = {}
  ): void {
    if (this.deferredShellHistoryWorktreeIds.has(worktreeId)) {
      this.installPendingOrcadMigrationReceivedBlobs(options)
    }
  }

  /** Read without consuming. */
  peekOrcadMigrationTerminalRestoreHint(
    paneKey: string,
    worktreeId: string,
    options: ClockOptions = {}
  ): string | null {
    return this.runtime.orcadTerminalRestoreHints.peek(paneKey, worktreeId, clock(options))
  }

  /** Consume after spawn, even if it used a different cwd. */
  consumeOrcadMigrationTerminalRestoreHint(paneKey: string, options: ClockOptions = {}): void {
    this.runtime.orcadTerminalRestoreHints.consume(paneKey, clock(options))
  }

  private installCommitted(
    migration: OrcadMigrationRequestIdentity,
    options: InstallOptions
  ): void {
    if (!this.commits.confirmDurable(migration)) {
      return
    }
    const install = this.blobInstall(migration, options)
    this.queueTerminalHistoryInstall(install)
    installOrcadMigrationReceivedBlobs(install)
  }

  private queueTerminalHistoryInstall(install: OrcadMigrationBlobInstall): void {
    const key = orcadMigrationStagingKey(install.migration)
    if (this.queuedTerminalHistory.has(key)) {
      return
    }
    this.queuedTerminalHistory.add(key)
    this.terminalHistoryInstalls = this.terminalHistoryInstalls.then(async () => {
      this.queuedTerminalHistory.delete(key)
      try {
        await installOrcadMigrationReceivedTerminalHistory(install)
      } catch (error) {
        console.error(
          `[orcad-migration] installing terminal history for ${install.migration.migrationId} failed:`,
          error
        )
      }
    })
  }

  private blobInstall(
    migration: OrcadMigrationRequestIdentity,
    options: InstallOptions
  ): OrcadMigrationBlobInstall {
    const { runtime } = this
    return {
      migration,
      root: runtime.orcadMigrationBlobRoot,
      terminalRestoreHints: runtime.orcadTerminalRestoreHints,
      shellHistoryRoot: getHistoryRoot(),
      terminalHistoryRoot: getDaemonHistoryDir(),
      paneShellPath: () => runtime.paneShellPath(runtime.state.settings?.terminalDefaultShell),
      worktreeHasLiveShells: options.worktreeHasLiveShells,
      deferredShellHistoryWorktreeIds: this.deferredShellHistoryWorktreeIds,
      paneWorktreeId: (paneKey) => findPaneWorktreeId(runtime.state, paneKey),
      workspacePath: (worktreeId) => findWorkspacePath(runtime.state, worktreeId),
      now: clock(options)
    }
  }
}

function clock(options: ClockOptions): number {
  return (options.now ?? (() => new Date()))().getTime()
}

// Same root a new terminal in this workspace opens at.
function findWorkspacePath(state: PersistedState, worktreeId: string): string | null {
  return resolveTerminalWorkspacePath(
    worktreeId,
    (id) => state.folderWorkspaces.find((folder) => folder.id === id)?.folderPath
  )
}

// The commit merged the moved session in with its worktree ids unchanged.
function findPaneWorktreeId(state: PersistedState, paneKey: string): string | null {
  const tabId = parsePaneKey(paneKey)?.tabId
  if (!tabId) {
    return null
  }
  const sessions = [state.workspaceSession, ...Object.values(state.workspaceSessionsByHostId ?? {})]
  for (const session of sessions) {
    for (const [worktreeId, tabs] of Object.entries(session?.tabsByWorktree ?? {})) {
      if (tabs.some((tab) => tab.id === tabId)) {
        return worktreeId
      }
    }
  }
  return null
}
