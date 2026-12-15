import { TOPOD_MIGRATION_BLOB_KIND_CONTRACTS } from '../../../../shared/topod-migration/topod-migration-blob-transfer'
import type { TopodMigrationManifest } from '../../../../shared/topod-migration/topod-migration-manifest'
import type { PersistedState } from '../../../../shared/topo-profiles/persisted-state-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { getHistoryRoot } from '../../../pty/history/terminal-history-paths'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import {
<<<<<<< HEAD:src/main/persistence/migrating-topod-catalog/blob-transfer/topod-migration-blob-install-persistence.ts
  findTopodMigrationImportReceipt,
  isTopodMigrationCommitDurable
} from '../catalog-commit/topod-catalog-receipt-ledger'
import { installTopodMigrationReceivedBlobs } from './topod-migration-blob-installers'
import { listTopodMigrationReceivedBlobNames } from './topod-migration-blob-staging'
import type { TopodMigrationRequestIdentity } from './topod-migration-staged-file'
=======
  findOrcadMigrationImportReceipt,
  isOrcadMigrationCommitDurable
} from '../catalog-commit/orcad-catalog-receipt-ledger'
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
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/persistence/migrating-orcad-catalog/blob-transfer/orcad-migration-blob-install-persistence.ts

type TopodMigrationBlobInstallRuntime = Pick<
  StoreRuntimeState,
  | 'state'
  | 'topodMigrationBlobRoot'
  | 'topodTerminalRestoreHints'
  | 'paneShellPath'
  | 'deferredShellHistoryWorktreeIds'
  | 'writeGeneration'
  | 'lastDurableWriteGeneration'
  | 'topodMigrationCommitWriteGenerations'
>

type ClockOptions = { now?: () => Date }
type InstallOptions = ClockOptions & {
  /** Defer history installation while shells run in its worktree. */
  worktreeHasLiveShells?: (worktreeId: string) => boolean
}

<<<<<<< HEAD:src/main/persistence/migrating-topod-catalog/blob-transfer/topod-migration-blob-install-persistence.ts
const topodMigrationBlobInstallContext = Symbol('TopodMigrationBlobInstallPersistence')
type TopodMigrationBlobInstallContext = {
  runtime: TopodMigrationBlobInstallRuntime
=======
const orcadMigrationBlobInstallContext = Symbol('OrcadMigrationBlobInstallPersistence')
type OrcadMigrationBlobInstallContext = {
  runtime: OrcadMigrationBlobInstallRuntime
  /** One terminal-history install at a time, so two never race on a blob; it never rejects. */
  terminalHistoryInstalls: Promise<void>
  /** Migrations queued but not started: a repeated trigger (state polls) adds no second install. */
  queuedTerminalHistory: Set<string>
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/persistence/migrating-orcad-catalog/blob-transfer/orcad-migration-blob-install-persistence.ts
}

export class TopodMigrationBlobInstallPersistence {
  readonly [topodMigrationBlobInstallContext]: TopodMigrationBlobInstallContext

<<<<<<< HEAD:src/main/persistence/migrating-topod-catalog/blob-transfer/topod-migration-blob-install-persistence.ts
  constructor(runtime: TopodMigrationBlobInstallRuntime) {
    this[topodMigrationBlobInstallContext] = { runtime }
=======
  constructor(runtime: OrcadMigrationBlobInstallRuntime) {
    this[orcadMigrationBlobInstallContext] = {
      runtime,
      terminalHistoryInstalls: Promise.resolve(),
      queuedTerminalHistory: new Set()
    }
  }

  /** Settles once every terminal-history install queued so far has finished or failed. */
  whenOrcadMigrationTerminalHistoryInstalled(): Promise<void> {
    return this[orcadMigrationBlobInstallContext].terminalHistoryInstalls
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/persistence/migrating-orcad-catalog/blob-transfer/orcad-migration-blob-install-persistence.ts
  }

  /** Wait for durable commit or a restart could lose both the catalog and its consumed blobs. */
  installTopodMigrationReceivedBlobs(
    manifest: TopodMigrationManifest,
    options: InstallOptions = {}
  ): void {
    const receipt = findTopodMigrationImportReceipt(
      this[topodMigrationBlobInstallContext].runtime.state,
      manifest
    )
    if (receipt?.manifestSha256 !== manifest.manifestSha256) {
      return
    }
<<<<<<< HEAD:src/main/persistence/migrating-topod-catalog/blob-transfer/topod-migration-blob-install-persistence.ts
    installCommitted(this[topodMigrationBlobInstallContext].runtime, manifest, options)
  }

  /** Recover interrupted installs; disk-loaded receipts already prove durability. */
  installPendingTopodMigrationReceivedBlobs(options: InstallOptions = {}): void {
    const { runtime } = this[topodMigrationBlobInstallContext]
=======
    installCommitted(this[orcadMigrationBlobInstallContext], manifest, options)
  }

  /** Recover interrupted installs; disk-loaded receipts already prove durability. */
  installPendingOrcadMigrationReceivedBlobs(options: InstallOptions = {}): void {
    const context = this[orcadMigrationBlobInstallContext]
    const { runtime } = context
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/persistence/migrating-orcad-catalog/blob-transfer/orcad-migration-blob-install-persistence.ts
    for (const receipt of [
      ...(runtime.state.topodMigrationImportReceipts ?? []),
      ...(runtime.state.topodMigrationEvictedReceipts ?? [])
    ]) {
      try {
        installCommitted(context, receipt, options)
      } catch (error) {
        console.error(
          `[topod-migration] installing received blobs for ${receipt.migrationId} failed:`,
          error
        )
      }
    }
  }

  /** Only the runtime installs pending shell history. */
  hasPendingTopodMigrationShellHistory(): boolean {
    const { runtime } = this[topodMigrationBlobInstallContext]
    return [
      ...(runtime.state.topodMigrationImportReceipts ?? []),
      ...(runtime.state.topodMigrationEvictedReceipts ?? [])
    ].some((receipt) =>
      listTopodMigrationReceivedBlobNames(
        runtime.topodMigrationBlobRoot,
        receipt,
        'shell-history'
      ).some((key) => TOPOD_MIGRATION_BLOB_KIND_CONTRACTS['shell-history'].key.test(key))
    )
  }

  installDeferredTopodMigrationShellHistory(
    worktreeId: string,
    options: InstallOptions = {}
  ): void {
    const { runtime } = this[topodMigrationBlobInstallContext]
    if (runtime.deferredShellHistoryWorktreeIds.has(worktreeId)) {
      this.installPendingTopodMigrationReceivedBlobs(options)
    }
  }

  /** Read without consuming. */
  peekTopodMigrationTerminalRestoreHint(
    paneKey: string,
    worktreeId: string,
    options: ClockOptions = {}
  ): string | null {
    return this[topodMigrationBlobInstallContext].runtime.topodTerminalRestoreHints.peek(
      paneKey,
      worktreeId,
      clock(options)
    )
  }

  /** Consume after spawn, even if it used a different cwd. */
  consumeTopodMigrationTerminalRestoreHint(paneKey: string, options: ClockOptions = {}): void {
    this[topodMigrationBlobInstallContext].runtime.topodTerminalRestoreHints.consume(
      paneKey,
      clock(options)
    )
  }
}

function installCommitted(
<<<<<<< HEAD:src/main/persistence/migrating-topod-catalog/blob-transfer/topod-migration-blob-install-persistence.ts
  runtime: TopodMigrationBlobInstallRuntime,
  migration: TopodMigrationRequestIdentity,
  options: InstallOptions
): void {
  if (!isTopodMigrationCommitDurable(runtime, migration)) {
    return
  }
  installTopodMigrationReceivedBlobs({
=======
  context: OrcadMigrationBlobInstallContext,
  migration: OrcadMigrationRequestIdentity,
  options: InstallOptions
): void {
  if (!isOrcadMigrationCommitDurable(context.runtime, migration)) {
    return
  }
  const install = blobInstall(context.runtime, migration, options)
  queueTerminalHistoryInstall(context, install)
  installOrcadMigrationReceivedBlobs(install)
}

function queueTerminalHistoryInstall(
  context: OrcadMigrationBlobInstallContext,
  install: OrcadMigrationBlobInstall
): void {
  const key = orcadMigrationStagingKey(install.migration)
  if (context.queuedTerminalHistory.has(key)) {
    return
  }
  context.queuedTerminalHistory.add(key)
  context.terminalHistoryInstalls = context.terminalHistoryInstalls.then(async () => {
    context.queuedTerminalHistory.delete(key)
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

function blobInstall(
  runtime: OrcadMigrationBlobInstallRuntime,
  migration: OrcadMigrationRequestIdentity,
  options: InstallOptions
): OrcadMigrationBlobInstall {
  return {
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/persistence/migrating-orcad-catalog/blob-transfer/orcad-migration-blob-install-persistence.ts
    migration,
    root: runtime.topodMigrationBlobRoot,
    terminalRestoreHints: runtime.topodTerminalRestoreHints,
    shellHistoryRoot: getHistoryRoot(),
    terminalHistoryRoot: getDaemonHistoryDir(),
    paneShellPath: () => runtime.paneShellPath(runtime.state.settings?.terminalDefaultShell),
    worktreeHasLiveShells: options.worktreeHasLiveShells,
    deferredShellHistoryWorktreeIds: runtime.deferredShellHistoryWorktreeIds,
    paneWorktreeId: (paneKey) => findPaneWorktreeId(runtime.state, paneKey),
    workspacePath: (worktreeId) => findWorkspacePath(runtime.state, worktreeId),
    now: clock(options)
  }
}

function clock(options: ClockOptions): number {
  return (options.now ?? (() => new Date()))().getTime()
}

// A git worktree id carries its path; a folder workspace's is on its record.
function findWorkspacePath(state: PersistedState, worktreeId: string): string | null {
  const separator = worktreeId.indexOf('::')
  if (separator > 0) {
    return worktreeId.slice(separator + 2) || null
  }
  return state.folderWorkspaces.find((folder) => folder.id === worktreeId)?.folderPath ?? null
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
