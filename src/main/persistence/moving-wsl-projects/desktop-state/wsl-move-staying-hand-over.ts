/**
 * A workspace whose folder the host could not see at the move stays here. Once the host's own Git
 * lists that folder, its name, tabs and unsaved text go to the host, once per move.
 */
import type {
  HostWorktreeListing,
  ListedHostWorktree
} from '../../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import type { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import type { Store } from '../../loading-store/store'
import { errorMessage } from '../../../../shared/errors/error-message'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForLocalPlatform } from '../../../../shared/file-access/cross-platform-path'
import { toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import {
  isWslMoveCutoverFinished,
  wslMoveCutoverScope,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  OrcadStayedTabsImport,
  OrcadStayedTabsImportResult
} from '../../../../shared/orcad-migration/orcad-stayed-tabs-import'
import type { WslMoveStayedWorkspace } from '../../../../shared/wsl-move/wsl-move-stayed-workspace'
import type { WslMoveKeptEditsSetting } from '../../../../shared/wsl-move/wsl-move-kept-edit'
import { composeWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import {
  scanWslMoveCutoverChain,
  scanWslMoveCutovers
} from '../cutover-recovery/wsl-move-cutover-journal'
import type { OrcadMigrationPathRewriter } from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import { wslMoveStayedTabs } from './wsl-move-stayed-tabs'
import { chosenName, stayedPathRewriter } from './wsl-move-stayed-workspace-host-names'
import { wslMoveKeptEditId } from './wsl-move-kept-edits'
import { wslMoveUnsavedEdits } from './wsl-move-unsaved-edits'

export type StayingHandOverPorts = {
  userDataPath: string
  profile: Pick<Store, 'getWorkspaceSession' | 'getWorktreeMetaForHost'> & {
    getSettings: () => WslMoveKeptEditsSetting
  }
  overlay: Pick<RemoteServerDesktopOverlayStore, 'ready' | 'stageMovedDrafts' | 'isMoveHandedOver'>
  /** Throws when the host did not answer; never starts or connects it. */
  setHostName: (environmentId: string, worktreeId: string, displayName: string) => Promise<void>
  /** Throws like `setHostName`; `host-outdated`: the host doesn't know the call, and was sent nothing. */
  sendTabs: (
    environmentId: string,
    tabs: OrcadStayedTabsImport
  ) => Promise<OrcadStayedTabsImportResult | 'host-outdated'>
  noteStayedWorkspace: (workspace: WslMoveStayedWorkspace) => void
}

const comparable = (windowsPath: string): string =>
  normalizeRuntimePathForLocalPlatform(windowsPath, 'win32')

const holdsRepo = (cutover: Readonly<WslMoveCutover>, repoId: string): boolean =>
  wslMoveCutoverScope(cutover).repoIds.includes(repoId)

/** The host's newest move of the project: an older one may name folders that have moved since. */
function newestMoveOf(
  userDataPath: string,
  environmentId: string,
  repoId: string
): Readonly<WslMoveCutover> | undefined {
  const isOfRepo = (cutover: Readonly<WslMoveCutover>): boolean =>
    cutover.destinationEnvironmentId === environmentId && holdsRepo(cutover, repoId)
  const journalKey = scanWslMoveCutovers(userDataPath).find(isOfRepo)?.journalKey
  return journalKey === undefined
    ? undefined
    : scanWslMoveCutoverChain(userDataPath, journalKey).findLast(isOfRepo)
}

/** What still keeps a workspace here after a listing; null when nothing does. */
export type StayingHandOverWait = 'move-unfinished' | 'folder-missing' | null

type HandOverPart = 'text' | 'name' | 'tabs' | 'output' | 'chats'

// A migration id holds no colon.
const handOverId = (migrationId: string, part: HandOverPart, hostWorktreeId: string): string =>
  `${migrationId}:${part}:${hostWorktreeId}`

/** Whether the text of a workspace saved here under `owner` went over; `handedOver`: the host's ids. */
export function hasStayingTextGoneOver(
  handedOver: readonly string[],
  cutover: Readonly<WslMoveCutover>,
  owner: string
): boolean {
  const local = splitWorktreeId(normalizeWorkspaceSessionKeyToWorkspaceId(owner))
  const prefix = handOverId(cutover.migrationId, 'text', '')
  return handedOver.some((id) => {
    const onHost = id.startsWith(prefix) ? splitWorktreeId(id.slice(prefix.length)) : null
    return (
      onHost !== null &&
      onHost.repoId === local?.repoId &&
      comparable(toWindowsWslPath(onHost.worktreePath, cutover.manifest.source.distro)) ===
        comparable(local.worktreePath)
    )
  })
}

const stagedInThisRun = new Set<string>()
const inFlight = new Set<string>()

/** Whether a hand-over's staged text may go to the windows; null for the id of a move itself. */
export function readStayingHandOver(
  userDataPath: string,
  id: string
): { release: Record<string, never> | null | 'put-back' } | null {
  const [migrationId, part, repoId] = id.split(':')
  if (!part) {
    return null
  }
  // Windows read recovered text only as they start; before that, typing would replace it unseen.
  if (stagedInThisRun.has(id)) {
    return { release: null }
  }
  try {
    const isHeld = scanWslMoveCutovers(userDataPath).some(
      (cutover) =>
        cutover.migrationId === migrationId &&
        isWslMoveCutoverFinished(cutover) &&
        holdsRepo(cutover, repoId)
    )
    return { release: isHeld ? {} : 'put-back' }
  } catch {
    return { release: null }
  }
}

export async function handOverStayingWorkspaces(
  ports: StayingHandOverPorts,
  listing: HostWorktreeListing
): Promise<StayingHandOverWait> {
  const { environmentId, repoId } = listing
  const owner = newestMoveOf(ports.userDataPath, environmentId, repoId)
  if (!owner?.unmovedWorktreePaths?.length) {
    return null
  }
  if (!isWslMoveCutoverFinished(owner)) {
    return 'move-unfinished'
  }
  // Until it is loaded, what already went over reads as not handed over.
  await ports.overlay.ready()
  let wait: StayingHandOverWait = null
  const { distro } = owner.manifest.source
  const rewriter = stayedPathRewriter(owner)
  for (const listed of listing.worktrees) {
    const shown = comparable(toWindowsWslPath(listed.path, distro))
    const localIds = owner.unmovedWorktreePaths
      .filter((path) => comparable(path) === shown)
      .map((path) => composeWorktreeId(repoId, path))
    if (localIds.length === 0) {
      continue
    }
    const workspace = { ports, owner, listed, localIds, rewriter }
    if (listed.isFolderMissing) {
      wait = 'folder-missing'
      ports.noteStayedWorkspace(keptWhileMissing(workspace))
    } else {
      ports.noteStayedWorkspace(await handOver(workspace))
    }
  }
  return wait
}

type StayedWorkspace = {
  ports: StayingHandOverPorts
  owner: Readonly<WslMoveCutover>
  listed: ListedHostWorktree
  localIds: readonly string[]
  rewriter: OrcadMigrationPathRewriter
}

const isDone = ({ ports, owner, listed }: StayedWorkspace, part: HandOverPart): boolean =>
  ports.overlay.isMoveHandedOver(
    owner.destinationEnvironmentId,
    handOverId(owner.migrationId, part, listed.id)
  )

const stayedTabsOf = ({ ports, listed, localIds, rewriter }: StayedWorkspace) =>
  wslMoveStayedTabs(
    ports.profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID),
    localIds,
    listed.path,
    rewriter
  )

const onHost = ({ owner, listed }: StayedWorkspace): WslMoveStayedWorkspace => ({
  environmentId: owner.destinationEnvironmentId,
  worktreeId: listed.id,
  distro: owner.manifest.source.distro
})

function keptWhileMissing(workspace: StayedWorkspace): WslMoveStayedWorkspace {
  const isKept = !isDone(workspace, 'tabs') && stayedTabsOf(workspace).session !== null
  const holdsText = !isDone(workspace, 'text') && Object.keys(unsavedText(workspace)).length > 0
  return {
    ...onHost(workspace),
    ...(isKept || holdsText ? { tabsKept: 'folder-missing' } : {}),
    ...(holdsText ? { textKept: true } : {})
  }
}

async function handOver(workspace: StayedWorkspace): Promise<WslMoveStayedWorkspace> {
  const { ports, owner, listed, localIds } = workspace
  const environmentId = owner.destinationEnvironmentId
  // Apart: a host that refuses one part must not keep the others here.
  await once(workspace, 'text', () => {
    const drafts = unsavedText(workspace)
    // The window may save its text only later; taking nothing as done would leave it here for good.
    return Object.keys(drafts).length > 0 ? drafts : null
  })
  await once(workspace, 'name', async () => {
    const name = listed.isNameAutomatic ? chosenName(ports.profile, localIds, listed.branch) : null
    if (name) {
      await ports.setHostName(environmentId, listed.id, name)
    }
    return {}
  })
  const tabsKept = await handOverTabs(workspace)
  const wentNow = (part: HandOverPart): boolean =>
    stagedInThisRun.has(handOverId(owner.migrationId, part, listed.id))
  return {
    ...onHost(workspace),
    ...(tabsKept ? { tabsKept } : {}),
    ...(wentNow('text') ? { textOpensAtNextStart: true } : {}),
    ...(wentNow('output') ? { outputKept: true } : {}),
    ...(wentNow('chats') ? { chatsKept: true } : {})
  }
}

type TabsKept = WslMoveStayedWorkspace['tabsKept']
/** Hand-overs a host answered in this run but left something out of; the next start asks it again. */
const leftOutInThisRun = new Map<string, TabsKept>()

async function handOverTabs(workspace: StayedWorkspace): Promise<TabsKept> {
  const { ports, owner, listed } = workspace
  const { migrationId, destinationEnvironmentId } = owner
  const id = handOverId(migrationId, 'tabs', listed.id)
  const leftOut = leftOutInThisRun.get(id)
  if (leftOut) {
    return leftOut
  }
  // Another listing sending them now says how that went.
  if (isDone(workspace, 'tabs') || inFlight.has(id)) {
    return undefined
  }
  const { session, hasTerminals, hasChats, leavesSome } = stayedTabsOf(workspace)
  // Told once: they are in the sidebar's list whatever happens to the tabs.
  await once(workspace, 'chats', () => (hasChats ? {} : null))
  if (!session) {
    return leavesSome ? 'not-taken' : undefined
  }
  let isOutdated = false
  await once(workspace, 'tabs', async () => {
    const answer = await ports.sendTabs(destinationEnvironmentId, {
      migrationId,
      worktreeId: listed.id,
      session
    })
    if (answer === 'host-outdated') {
      isOutdated = true
      return null
    }
    const { notTaken } = answer
    const tookTerminals = notTaken?.every(({ kind }) => kind !== 'terminal') === true
    await once(workspace, 'output', () => (hasTerminals && tookTerminals ? {} : null))
    // Without a list the host can't say what it took, so all of it counts as still here.
    if (!notTaken || leavesSome || notTaken.some(({ reason }) => reason !== 'already-open')) {
      const waits = notTaken?.some(({ reason }) => reason === 'has-own-tabs')
      leftOutInThisRun.set(id, waits ? 'host-has-tabs' : 'not-taken')
      return null
    }
    return {}
  })
  if (isDone(workspace, 'tabs')) {
    return undefined
  }
  return isOutdated ? 'host-outdated' : (leftOutInThisRun.get(id) ?? 'not-taken')
}

type Drafts = ReturnType<typeof wslMoveUnsavedEdits>

/** The staged entry is also what remembers, on disk, that this part went over; null: it did not. */
async function once(
  workspace: StayedWorkspace,
  part: HandOverPart,
  run: () => Drafts | null | Promise<Drafts | null>
): Promise<void> {
  const { ports, owner, listed } = workspace
  const id = handOverId(owner.migrationId, part, listed.id)
  if (inFlight.has(id) || isDone(workspace, part)) {
    return
  }
  inFlight.add(id)
  try {
    const drafts = await run()
    if (!drafts) {
      return
    }
    stagedInThisRun.add(id)
    ports.overlay.stageMovedDrafts(owner.destinationEnvironmentId, {
      migrationId: id,
      drafts,
      isMovedWorkspace: () => false
    })
  } catch (error) {
    stagedInThisRun.delete(id)
    // The host's next listing tries again.
    console.warn(
      `[wsl-move] Could not hand over the ${part} of a workspace that stayed:`,
      errorMessage(error)
    )
  } finally {
    inFlight.delete(id)
  }
}

function unsavedText({ ports, owner, listed, localIds, rewriter }: StayedWorkspace): Drafts {
  const { profile } = ports
  const { destinationEnvironmentId } = owner
  const answered = new Set(profile.getSettings().wslMoveKeptEditsAnswered)
  return wslMoveUnsavedEdits(profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID), {
    inScope: (key) => localIds.includes(normalizeWorkspaceSessionKeyToWorkspaceId(key)),
    isShownWorktree: () => true,
    worktreeId: () => listed.id,
    path: (path) => rewriter.path(path, 'absolute'),
    destinationEnvironmentId,
    // The user already opened these from the kept edits, or hid them.
    leavesOut: (worktreeId, text) =>
      answered.has(wslMoveKeptEditId(destinationEnvironmentId, { ...text, worktreeId }))
  })
}
