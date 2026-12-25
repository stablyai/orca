/**
 * A workspace whose folder the host could not see at the move stays here. Once the host's own Git
 * lists that folder, its name and unsaved text go to the host, once per move.
 */
import type {
  HostWorktreeListing,
  ListedHostWorktree
} from '../../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import type { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import type { Store } from '../../loading-store/store'
import { errorMessage } from '../../../../shared/errors/error-message'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { toWindowsWslPath, toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import {
  isWslMoveCutoverFinished,
  wslMoveCutoverScope,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { composeWorktreeId } from '../../../../shared/worktree/id'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { worktreeDisplayName } from '../../../workspaces/catalog/worktree-metadata-merge'
import { scanWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { createUncToLinuxPathRewriter } from '../manifest-scope/wsl-move-path-rewriter'
import { wslMoveUnsavedEdits } from './wsl-move-unsaved-edits'

export type StayingHandOverPorts = {
  userDataPath: string
  profile: Pick<Store, 'getWorkspaceSession' | 'getWorktreeMetaForHost'>
  overlay: Pick<RemoteServerDesktopOverlayStore, 'stageMovedDrafts' | 'hasTakenMovedDrafts'>
  /** Throws when the host did not answer; never starts or connects it. */
  setHostName: (environmentId: string, worktreeId: string, displayName: string) => Promise<void>
}

const DRIVE_LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']

const comparable = (windowsPath: string): string =>
  windowsPath
    .replace(/\\/g, '/')
    .replace(/(.)\/+$/, '$1')
    .replace(/^[a-z]:/, (drive) => drive.toUpperCase())

const holdsRepo = (cutover: Readonly<WslMoveCutover>, repoId: string): boolean =>
  isWslMoveCutoverFinished(cutover) && wslMoveCutoverScope(cutover).repoIds.includes(repoId)

type HandOverPart = 'text' | 'name'

// A migration id holds no colon.
const handOverId = (migrationId: string, part: HandOverPart, hostWorktreeId: string): string =>
  `${migrationId}:${part}:${hostWorktreeId}`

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
      (cutover) => cutover.migrationId === migrationId && holdsRepo(cutover, repoId)
    )
    return { release: isHeld ? {} : 'put-back' }
  } catch {
    return { release: null }
  }
}

export async function handOverStayingWorkspaces(
  ports: StayingHandOverPorts,
  listing: HostWorktreeListing
): Promise<void> {
  const { environmentId, repoId } = listing
  const owner = scanWslMoveCutovers(ports.userDataPath).find(
    (cutover) =>
      cutover.destinationEnvironmentId === environmentId &&
      Boolean(cutover.unmovedWorktreePaths?.length) &&
      holdsRepo(cutover, repoId)
  )
  if (!owner) {
    return
  }
  const { distro } = owner.manifest.source
  for (const listed of listing.worktrees) {
    const shown = comparable(toWindowsWslPath(listed.path, distro))
    const localIds = (owner.unmovedWorktreePaths ?? [])
      .filter((path) => comparable(path) === shown)
      .map((path) => composeWorktreeId(repoId, path))
    if (localIds.length === 0) {
      continue
    }
    const target = { environmentId, migrationId: owner.migrationId, listed }
    // Apart: a host that refuses the name must not keep the text here.
    await once(ports, target, 'text', () => unsavedText(ports.profile, owner, listed, localIds))
    await once(ports, target, 'name', async () => {
      const name = listed.isNameAutomatic
        ? chosenName(ports.profile, localIds, listed.branch)
        : null
      if (name) {
        await ports.setHostName(environmentId, listed.id, name)
      }
      return {}
    })
  }
}

type Drafts = ReturnType<typeof wslMoveUnsavedEdits>

/** The staged entry is also what remembers, on disk, that this part went over. */
async function once(
  { overlay }: StayingHandOverPorts,
  target: { environmentId: string; migrationId: string; listed: ListedHostWorktree },
  part: HandOverPart,
  run: () => Drafts | Promise<Drafts>
): Promise<void> {
  const id = handOverId(target.migrationId, part, target.listed.id)
  if (inFlight.has(id) || overlay.hasTakenMovedDrafts(target.environmentId, id)) {
    return
  }
  inFlight.add(id)
  try {
    const drafts = await run()
    stagedInThisRun.add(id)
    overlay.stageMovedDrafts(target.environmentId, {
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

function unsavedText(
  profile: StayingHandOverPorts['profile'],
  owner: Readonly<WslMoveCutover>,
  listed: ListedHostWorktree,
  localIds: readonly string[]
): Drafts {
  const { distro } = owner.manifest.source
  const rewrite = createUncToLinuxPathRewriter(distro, [
    ...(owner.mappedDrives ?? []),
    ...DRIVE_LETTERS.map((letter) => ({
      letter,
      share: toWindowsWslUncPath(`/mnt/${letter.toLowerCase()}`, distro)
    }))
  ])
  return wslMoveUnsavedEdits(profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID), {
    inScope: (key) => localIds.includes(normalizeWorkspaceSessionKeyToWorkspaceId(key)),
    isShownWorktree: () => true,
    worktreeId: () => listed.id,
    path: (path) => rewrite.path(path, 'absolute'),
    destinationEnvironmentId: owner.destinationEnvironmentId
  })
}

/** The name the user gave it here; null when it only ever showed its branch. */
function chosenName(
  profile: StayingHandOverPorts['profile'],
  localIds: readonly string[],
  branch: string
): string | null {
  for (const localId of localIds) {
    const meta = profile.getWorktreeMetaForHost(localId, LOCAL_EXECUTION_HOST_ID)
    const shown = worktreeDisplayName(meta, branch.replace(/^refs\/heads\//, ''), '')
    if (shown.displayNameMode === 'fixed' && shown.displayName.trim()) {
      return shown.displayName.trim()
    }
  }
  return null
}
