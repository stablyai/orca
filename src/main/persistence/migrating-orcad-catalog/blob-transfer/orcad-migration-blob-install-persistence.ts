import { ORCAD_MIGRATION_BLOB_KIND_CONTRACTS } from '../../../../shared/orcad-migration/orcad-migration-blob-transfer'
import type { OrcadMigrationManifest } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { getHistoryRoot } from '../../../pty/history/terminal-history-paths'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import {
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

type OrcadMigrationBlobInstallRuntime = Pick<
  StoreRuntimeState,
  | 'state'
  | 'orcadMigrationBlobRoot'
  | 'orcadTerminalRestoreHints'
  | 'paneShellPath'
  | 'deferredShellHistoryWorktreeIds'
  | 'writeGeneration'
  | 'lastDurableWriteGeneration'
  | 'orcadMigrationCommitWriteGenerations'
>

type ClockOptions = { now?: () => Date }
type InstallOptions = ClockOptions & {
  /** Defer history installation while shells run in its worktree. */
  worktreeHasLiveShells?: (worktreeId: string) => boolean
}

const orcadMigrationBlobInstallContext = Symbol('OrcadMigrationBlobInstallPersistence')
type OrcadMigrationBlobInstallContext = {
  runtime: OrcadMigrationBlobInstallRuntime
  /** One terminal-history install at a time, so two never race on a blob; it never rejects. */
  terminalHistoryInstalls: Promise<void>
  /** Migrations queued but not started: a repeated trigger (state polls) adds no second install. */
  queuedTerminalHistory: Set<string>
}

export class OrcadMigrationBlobInstallPersistence {
  readonly [orcadMigrationBlobInstallContext]: OrcadMigrationBlobInstallContext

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
  }

  /** Wait for durable commit or a restart could lose both the catalog and its consumed blobs. */
  installOrcadMigrationReceivedBlobs(
    manifest: OrcadMigrationManifest,
    options: InstallOptions = {}
  ): void {
    const receipt = findOrcadMigrationImportReceipt(
      this[orcadMigrationBlobInstallContext].runtime.state,
      manifest
    )
    if (receipt?.manifestSha256 !== manifest.manifestSha256) {
      return
    }
    installCommitted(this[orcadMigrationBlobInstallContext], manifest, options)
  }

  /** Recover interrupted installs; disk-loaded receipts already prove durability. */
  installPendingOrcadMigrationReceivedBlobs(options: InstallOptions = {}): void {
    const context = this[orcadMigrationBlobInstallContext]
    const { runtime } = context
    for (const receipt of [
      ...(runtime.state.orcadMigrationImportReceipts ?? []),
      ...(runtime.state.orcadMigrationEvictedReceipts ?? [])
    ]) {
      try {
        installCommitted(context, receipt, options)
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
    const { runtime } = this[orcadMigrationBlobInstallContext]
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
    const { runtime } = this[orcadMigrationBlobInstallContext]
    if (runtime.deferredShellHistoryWorktreeIds.has(worktreeId)) {
      this.installPendingOrcadMigrationReceivedBlobs(options)
    }
  }

  /** Read without consuming. */
  peekOrcadMigrationTerminalRestoreHint(
    paneKey: string,
    worktreeId: string,
    options: ClockOptions = {}
  ): string | null {
    return this[orcadMigrationBlobInstallContext].runtime.orcadTerminalRestoreHints.peek(
      paneKey,
      worktreeId,
      clock(options)
    )
  }

  /** Consume after spawn, even if it used a different cwd. */
  consumeOrcadMigrationTerminalRestoreHint(paneKey: string, options: ClockOptions = {}): void {
    this[orcadMigrationBlobInstallContext].runtime.orcadTerminalRestoreHints.consume(
      paneKey,
      clock(options)
    )
  }
}

function installCommitted(
  context: OrcadMigrationBlobInstallContext,
  migration: OrcadMigrationRequestIdentity,
  options: InstallOptions
): void {
  if (!isOrcadMigrationCommitDurable(context.runtime, migration)) {
    return
  }
  const install = blobInstall(context.runtime, migration, options)
  try {
    installOrcadMigrationReceivedBlobs(install)
  } finally {
    queueTerminalHistoryInstall(context, install)
  }
}

// Why queued: its fsyncs would otherwise stall the event loop for every trigger, load included.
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
    migration,
    root: runtime.orcadMigrationBlobRoot,
    terminalRestoreHints: runtime.orcadTerminalRestoreHints,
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
