import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { BotsKeyboardCycleEntry } from './bots-keyboard-cycle-entries'
import type { StandaloneChatKeyboardCycleEntry } from './standalone-chats-keyboard-cycle-entries'
import {
  getCyclableRowIdentity,
  getCyclableSidebarTargets,
  resolveCycleAnchorExecutionHostId,
  resolveCycleAnchorWorktreeId,
  resolveCycledSidebarTarget,
  type resolveCycledWorkspaceRow,
  resolveCycledWorktreeId
} from './worktree-keyboard-cycle'
import type { RenderedWorkspaceRow } from './worktree-sidebar-row-preference'

/** Where one Previous/Next workspace step lands: a Projects row, a popped-out project marker, a Chats row, or a Bots row. */
export type SidebarCycleStop =
  | { section: 'projects'; row: RenderedWorkspaceRow }
  | { section: 'project-window'; windowKey: string; key: string }
  | { section: 'standalone-chats'; entry: StandaloneChatKeyboardCycleEntry }
  | { section: 'bots'; entry: BotsKeyboardCycleEntry }

type CycleCandidate = { identity: string; worktreeId: string; stop: SidebarCycleStop }

/**
 * One keyboard step over both sidebar sections in screen order, wrapping at either end. Bots lists
 * its rows outside the Projects list, so a cycle over Projects alone could leave a bot but never
 * come back to it. An active workspace outside the cycle, such as a bot worker, enters at the
 * first stop going down or the last going up. History supplies an anchor when no workspace is active.
 */
export function resolveCycledSidebarStop(
  args: Parameters<typeof resolveCycledWorkspaceRow>[0] & {
    botsEntries: readonly BotsKeyboardCycleEntry[]
    standaloneChatEntries?: readonly StandaloneChatKeyboardCycleEntry[]
    activeStandaloneChatKey?: string | null
    /** Bots sits above Projects (the sidebar's default order). */
    botsFirst: boolean
    /** Folded Projects hides its rows, so only Bots/Chats remain in the cycle. */
    projectsShown: boolean
    /** Host identities stepped over, as a row that failed to open; the step lands past them. */
    skipIdentities?: ReadonlySet<string>
  }
): SidebarCycleStop | null {
  const standaloneChatEntries = args.standaloneChatEntries ?? []
  if (
    args.projectsShown &&
    args.botsEntries.length === 0 &&
    standaloneChatEntries.length === 0 &&
    !args.skipIdentities?.size
  ) {
    const target = resolveCycledSidebarTarget(args)
    if (!target) {
      return null
    }
    return target.kind === 'project-window'
      ? { section: 'project-window', windowKey: target.windowKey, key: target.key }
      : { section: 'projects', row: target.row }
  }
  const projectCandidates: CycleCandidate[] = args.projectsShown
    ? getCyclableSidebarTargets(args.rows, args.pinnedDisplayPolicy).map((target) =>
        target.kind === 'project-window'
          ? {
              identity: target.key,
              worktreeId: '',
              stop: { section: 'project-window', windowKey: target.windowKey, key: target.key }
            }
          : {
              identity: getCyclableRowIdentity(target.row),
              worktreeId: target.row.worktree.id,
              stop: { section: 'projects', row: target.row }
            }
      )
    : []
  const chatCandidates: CycleCandidate[] = standaloneChatEntries.map((entry) => {
    const stop: SidebarCycleStop = { section: 'standalone-chats', entry }
    return { identity: getSidebarCycleStopIdentity(stop), worktreeId: entry.worktreeId, stop }
  })
  const botCandidates: CycleCandidate[] = args.botsEntries.map((entry) => {
    const stop: SidebarCycleStop = { section: 'bots', entry }
    return { identity: getSidebarCycleStopIdentity(stop), worktreeId: entry.worktreeId, stop }
  })
  const candidates: CycleCandidate[] = []
  const seen = new Set<string>()
  // One stop per workspace/chat: Chats sits directly above Projects in the projects slot.
  for (const candidate of args.botsFirst
    ? [...botCandidates, ...chatCandidates, ...projectCandidates]
    : [...chatCandidates, ...projectCandidates, ...botCandidates]) {
    if (!seen.has(candidate.identity)) {
      seen.add(candidate.identity)
      candidates.push(candidate)
    }
  }
  const explicitActiveChatIdentity =
    args.activeStandaloneChatKey &&
    chatCandidates.some((candidate) => candidate.identity === args.activeStandaloneChatKey)
      ? args.activeStandaloneChatKey
      : standaloneChatEntries.find(
          (entry) =>
            entry.isActive &&
            (!args.activeWorktreeId || entry.worktreeId === args.activeWorktreeId) &&
            (!args.activeWorkspaceExecutionHostId ||
              entry.executionHostId === args.activeWorkspaceExecutionHostId)
        )?.entryKey
  const anchorWorktreeId = resolveCycleAnchorWorktreeId({
    activeWorktreeId: args.activeWorktreeId,
    navHistory: args.navHistory,
    navHistoryIndex: args.navHistoryIndex,
    worktreeIds: candidates
      .map((candidate) => candidate.worktreeId)
      .filter((worktreeId) => worktreeId.length > 0)
  })
  const anchorHostId = resolveCycleAnchorExecutionHostId({
    anchorWorktreeId,
    activeWorktreeId: args.activeWorktreeId,
    activeWorkspaceExecutionHostId: args.activeWorkspaceExecutionHostId,
    lastActiveWorkspace: args.lastActiveWorkspace
  })
  const activeIdentity =
    explicitActiveChatIdentity ??
    (anchorWorktreeId === null
      ? null
      : anchorHostId
        ? composeWorktreeHostIdentity(anchorHostId, anchorWorktreeId)
        : (candidates.find((candidate) => candidate.worktreeId === anchorWorktreeId)?.identity ??
          null))
  const identities = candidates.map((candidate) => candidate.identity)
  let nextIdentity = activeIdentity
  // A skipped row keeps its place, so a step from it still moves on from where it sits.
  for (let tries = 0; tries < identities.length; tries += 1) {
    nextIdentity = resolveCycledWorktreeId({
      worktreeIds: identities,
      activeWorktreeId: nextIdentity,
      direction: args.direction
    })
    if (nextIdentity === null) {
      return null
    }
    if (!args.skipIdentities?.has(nextIdentity)) {
      return candidates.find((candidate) => candidate.identity === nextIdentity)?.stop ?? null
    }
  }
  return null
}

/** A stop's host identity, as `skipIdentities` names it. */
export function getSidebarCycleStopIdentity(stop: SidebarCycleStop): string {
  if (stop.section === 'bots') {
    return composeWorktreeHostIdentity(stop.entry.executionHostId, stop.entry.worktreeId)
  }
  if (stop.section === 'standalone-chats') {
    return stop.entry.entryKey
  }
  if (stop.section === 'project-window') {
    return stop.key
  }
  return getCyclableRowIdentity(stop.row)
}

/** Where a step starts, host-qualified: the same id on two computers is two workspaces. */
export type SidebarCycleOrigin = {
  worktreeId: string | null
  executionHostId: ExecutionHostId | null
}

/** Pending held-key preview origin also tracks the front tab so sibling-tab switches in shared Home void it. */
export type PendingSidebarPreviewOrigin = SidebarCycleOrigin & {
  readonly frontTabId: string | null
}

export function shouldDropSidebarKeyboardPreview(args: {
  hasTarget: boolean
  isRepeat: boolean
}): boolean {
  return !args.hasTarget || !args.isRepeat
}

/** A hold's preview stands only while the workspace it started from is still in front: another
 *  input opening anything else mid-hold, the same id on another computer included, voids it, so
 *  the hold's commit can't take that choice back. */
export function isSidebarCycleOriginCurrent(
  from: SidebarCycleOrigin,
  now: SidebarCycleOrigin
): boolean {
  return from.worktreeId === now.worktreeId && from.executionHostId === now.executionHostId
}

export function isPendingSidebarPreviewOriginCurrent(
  from: PendingSidebarPreviewOrigin,
  now: PendingSidebarPreviewOrigin
): boolean {
  return isSidebarCycleOriginCurrent(from, now) && from.frontTabId === now.frontTabId
}

const PREVIEW_COMMIT_FIRST_REPEAT_MS = 120
const PREVIEW_COMMIT_MIN_MS = 50
const PREVIEW_COMMIT_MAX_MS = 200

// macOS can drop keyup while Cmd is held, so a missed repeat commits the preview.
export function sidebarPreviewCommitDelay(lastRepeatAt: number | null, now: number): number {
  return lastRepeatAt === null
    ? PREVIEW_COMMIT_FIRST_REPEAT_MS
    : Math.min(PREVIEW_COMMIT_MAX_MS, Math.max(PREVIEW_COMMIT_MIN_MS, (now - lastRepeatAt) * 1.5))
}
