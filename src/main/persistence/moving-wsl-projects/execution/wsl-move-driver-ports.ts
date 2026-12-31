/**
 * What the WSL move driver needs from the rest of the app, as ports, so the whole run is testable
 * with fakes and the production wiring stays in one place (wsl-move-driver-wiring).
 */
import type { WslMovedDistroVerdict } from '../orchestration/wsl-move-orchestrator-external-transitions'
import type { WslMoveCrossProjectRows } from './wsl-move-driver-blocked-projects'
import type { WslMoveBrowserCookieFreshPartitionReason } from '#shared/wsl-move/wsl-move-browser-cookie-copy'
import type { OrcadMigrationBlobDescriptor } from '#shared/orcad-migration/orcad-migration-blob-transfer'
import type {
  OrcadMigrationCatalogState,
  OrcadMigrationManifest
} from '#shared/orcad-migration/orcad-migration-manifest'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectMoveResumeWhen } from '#shared/project/move/project-move-pause'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { Repo } from '#shared/repository/repo-types'
import type { WslMoveProgressEvent } from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveCutover,
  WslMoveFocusBeforePause,
  WslMoveInitiator
} from '#shared/wsl-move/wsl-move-cutover'
import type {
  OrcadMigrationBlobDestination,
  OrcadMigrationBlobSource
} from '../../../managed-server/migration/transfers/orcad-migration-blob-coordinator'
import type { OrcadMigrationDestinationCatalog } from '../../../managed-server/migration/catalog/orcad-migration-destination-catalog'
import type { OrcadMigrationSnapshotSource } from '../../../managed-server/migration/transfers/orcad-migration-snapshot-coordinator'
import type { WslMoveHostHolding } from '../manifest-scope/wsl-move-delta-plan'
import type {
  WslMoveDriveWorkspacePorts,
  WslMoveSessionTabs
} from '../manifest-scope/wsl-move-drive-workspaces'
import type { WslMoveQuiesceDeps } from '../quiescence/wsl-move-quiesce'
import type { WslMoveUnsavedFile } from '#shared/wsl-move/wsl-move-typing-lock'
import type { WslMoveSleptScrollback } from '../terminal-state/wsl-move-slept-scrollback'
import type { WslMoveRestoreHintPane } from '../terminal-state/wsl-move-restore-hints'
import type {
  WslMoveManifestExport,
  WslMoveManifestExportRequest
} from '../manifest-scope/wsl-move-manifest-export'
import type { WslMoveGateInputs } from '../quiescence/wsl-move-terminal-gate'
import type { WslMappedDrive } from '#shared/wsl-move/wsl-mapped-drive-paths'
import type { WslMoveDriveShares } from '../manifest-scope/wsl-move-mapped-drives'
import type { WslMoveWindowsGitVerdict } from '../manifest-scope/wsl-move-windows-git-worktrees'

/** Throws `WslMoveScopeChangedError` when a planned row is gone: plan again. */
type WslMoveManifestExporter = (request: WslMoveManifestExportRequest) => WslMoveManifestExport

export type WslMoveHostServerState = 'update-pending' | 'restart-offered' | 'current'

/** The distro's WSL host, connected. */
export type WslMoveHost = {
  environmentId: string
  name: string
  /** The distro's registry id, which binds the move to this exact distro; absent when unknown. */
  distroGuid?: string
  capabilities: readonly string[]
  /**
   * What a missing WSL capability means: `update-pending`, it waits on an update; `restart-offered`,
   * it was not started as this distro's WSL host and its row offers Restart as WSL host; `current`, it waits on
   * no update and offers no restart. Absent when the host is not ready.
   */
  serverState?: WslMoveHostServerState
  /** Read after the connect re-saved the deployment link; absent when no Orca profile is active. */
  browserLoginsNotCarried?: WslMoveBrowserCookieFreshPartitionReason
  catalog: OrcadMigrationDestinationCatalog
  /** Commit naming every blob sent, so the host refuses a commit missing one. */
  commitWithBlobs: (
    manifest: OrcadMigrationManifest,
    expectedBlobs: readonly OrcadMigrationBlobDescriptor[]
  ) => Promise<OrcadMigrationCatalogState>
  blobs: Pick<OrcadMigrationBlobDestination, 'stageChunk'>
  readHolding: () => Promise<WslMoveHostHolding>
}

export type WslMoveCatalogRows = {
  repos: readonly Repo[]
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  /** This computer's saved tabs, of workspaces the user can still open. */
  savedTabs: WslMoveSessionTabs
  /** The distro whose Git makes a repo's worktrees; undefined for Git for Windows. */
  gitDistroOf?: (repo: Repo) => string | undefined
}

export type WslMoveTerminalScope = {
  workspaceIds: readonly string[]
  workspaceKeys: ReadonlySet<string>
}

export type WslMoveDriverDeps = {
  userDataPath: string
  readCatalog: () => WslMoveCatalogRows
  /** Null when the distro has no connected host; `no-answer` when its server didn't answer. */
  connectHost: (distro: string) => Promise<WslMoveHost | 'no-answer' | null>
  /**
   * From the distro registrations: false only when the name is gone and so is the recorded GUID
   * (a rename keeps it, and the renamed host may hold the commit); null when unreadable.
   */
  isDistroRegistered: (distro: string, distroGuid?: string) => Promise<boolean | null>
  /** Read from the registry now: is it still the distro the earlier moves and the saved host name? */
  checkDistro: (distro: string) => Promise<WslMovedDistroVerdict>
  exportManifest: WslMoveManifestExporter
  /** The saved rows that can name more than one project. */
  crossProjectRows: () => WslMoveCrossProjectRows
  /** What drive letters map to; absent off Windows, where no drive is mapped. */
  driveShares?: WslMoveDriveShares
  /** Whether the host's Git can take a mapped-drive or share-path repo, read through the share. */
  windowsGitVerdict?: (
    readablePath: string,
    distro: string,
    signal?: AbortSignal
  ) => Promise<WslMoveWindowsGitVerdict>
  /** Reads workspaces on a Windows drive; absent off Windows, where no project has one. */
  driveWorkspaces?: WslMoveDriveWorkspacePorts
  /** Archived, holding unsaved text or named by an automation: never left out for the move's size. */
  workspacesThatMustTravel?: () => (worktreeId: string) => boolean
  /** Which of these Linux paths the connected host's distro has. Reads only; throws when it can't tell. */
  foldersPresent: (
    environmentId: string,
    distro: string,
    paths: readonly string[]
  ) => Promise<ReadonlySet<string>>
  /** The real path of each of them that is there, links followed. Reads only; throws when it can't tell. */
  realFolders: (
    environmentId: string,
    distro: string,
    paths: readonly string[]
  ) => Promise<ReadonlyMap<string, string>>
  /** Which of them surely don't exist: not one it can't read. Reads only; throws when it can't tell. */
  foldersAbsent?: (
    environmentId: string,
    distro: string,
    paths: readonly string[]
  ) => Promise<ReadonlySet<string>>
  /** A fresh running check: the verdict's share reads would boot a stopped distro. */
  isDistroRunning?: (distro: string) => Promise<boolean>
  /** Busy, working, automation and dispatch facts for the scope, from their owning stores. */
  gateInputs: (scope: WslMoveTerminalScope) => Promise<WslMoveGateInputs>
  /**
   * Records the daemon's running sessions so `gateInputs` sees panes the window restored but has
   * not reopened yet; false or a throw when the daemon did not answer in time. Required: a move
   * that cannot take the census defers rather than gate on what main happens to have recorded.
   */
  refreshTerminals: () => Promise<boolean>
  /** The panes the scope's live terminals belong to; read before Sleep ends their sessions. */
  listPanes: (scope: WslMoveTerminalScope) => readonly WslMoveRestoreHintPane[]
  /**
   * The local session's focus, read just before the pause: the pause sleeps the active workspace,
   * which clears and saves the focus, so the post-commit rewrite would find none to move.
   */
  sessionFocus: () => WslMoveFocusBeforePause
  /**
   * Panes slept before the move: bindings the saved session or the window still holds, checked
   * against the scope. Their checkpoints give the folder the restore hints carry.
   */
  sleptSessionPanes?: (
    workspaceIds: readonly string[],
    reported: readonly WslMoveRestoreHintPane[]
  ) => readonly WslMoveRestoreHintPane[]
  /** Live bridge panes' shell folders by session id, read in their distro; absent off Windows. */
  shellCwds?: (panes: readonly WslMoveRestoreHintPane[]) => Promise<ReadonlyMap<string, string>>
  /** Whether this desktop's saved session holds the file's unsaved text, which the move carries. */
  holdsUnsavedText?: (file: WslMoveUnsavedFile) => boolean
  quiesce: Pick<
    WslMoveQuiesceDeps,
    | 'sleepWorkspaces'
    | 'lateSleepEnds'
    | 'livePtyIds'
    | 'terminalName'
    | 'captureRestoreHints'
    | 'proveExited'
    | 'wait'
  >
  snapshots: OrcadMigrationSnapshotSource
  /**
   * After Sleep, each paused pane's daemon checkpoint as the buffer a terminal restores from. A
   * slept pane has no renderer snapshot, so this is its only scrollback.
   */
  sleptScrollback?: (
    panes: readonly WslMoveRestoreHintPane[],
    distro: string,
    migrationId: string,
    /** The scope's workspaces, for panes slept before the move (no live terminal to list). */
    workspaceIds: readonly string[],
    /** The window's bindings of slept panes, which main no longer holds; checked before use. */
    reported: readonly WslMoveRestoreHintPane[],
    /** The plan's mapped drives, for a checkpoint folder spelled `W:\x`. */
    mappedDrives: readonly WslMappedDrive[]
  ) => Promise<WslMoveSleptScrollback>
  shellHistory: (
    distro: string,
    worktrees: WslMoveManifestExport['worktrees']
  ) => Promise<{ descriptors: OrcadMigrationBlobDescriptor[]; source: OrcadMigrationBlobSource }>
  /**
   * Right before the commit request, synchronously: this desktop's unsaved edits of the moved
   * projects, on disk where a window on the host reads them. A throw stops the move.
   */
  keepUnsavedEdits: (cutover: WslMoveCutover) => void
  /** After commit: rewrite this desktop's main-process stores; the renderer then reloads. */
  finishOnDesktop: () => Promise<void>
  progress: (event: WslMoveProgressEvent) => void
  /** After a move, once nothing waits for it: workspaces the host doesn't show, by name. */
  noteUnlistedWorkspaces?: (distro: string, names: readonly string[]) => void
  /** The run ended without a commit: every window may show, and so wake, what the pause slept. */
  resumePausedWorkspaces: (when: ProjectMoveResumeWhen) => void
  newMigrationId: () => string
  now: () => Date
  /** Whether a phone connected through another computer would stop seeing moved projects. */
  relayedPhonesLoseProjects?: () => boolean
  /** Journaled with the move, for telemetry on its later undo or host failure; absent reads `unknown`. */
  initiator?: WslMoveInitiator
  /**
   * Waits a while for terminals still starting in these workspaces, which no gate sees yet. The
   * workspaces it returns hold the move: nothing is paused, and it looks again later.
   */
  settleTerminalStarts?: (workspaceIds: readonly string[], distro: string) => Promise<string[]>
  /**
   * Asked once the move is prepared, right before it pauses any terminal: false ends it as
   * cancelled, nothing slept. Orca's own move asks whether the user is still away.
   */
  mayPause?: () => boolean | Promise<boolean>
}
