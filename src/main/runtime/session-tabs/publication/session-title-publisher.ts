import { OrcaRuntimeWithStopTerminalsForProject } from '../../terminal/stop/project-terminal-stop'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { windowOwns } from '../person/person-workspace-target'

export type SessionTitlePublisher = {
  windowId: number
  rendererGeneration: string
  surfaceIds: ReadonlySet<string>
}

export type SessionTitleAuthority = ReadonlyMap<string, ReadonlySet<string>>

export type ScopedSessionTitleAuthority = {
  record: (worktreeId: string) => void
  republish: (alreadyChanged?: ReadonlySet<string>) => void
}

function surfaceIdsDiffer(
  previous: ReadonlySet<string> | undefined,
  next: ReadonlySet<string> | undefined
): boolean {
  const prevSize = previous?.size ?? 0
  const nextSize = next?.size ?? 0
  if (prevSize !== nextSize) {
    return true
  }
  if (prevSize === 0 || !previous) {
    return false
  }
  for (const id of previous) {
    if (!next?.has(id)) {
      return true
    }
  }
  return false
}

export abstract class OrcaRuntimeWithSessionTitleAuthority extends OrcaRuntimeWithStopTerminalsForProject {
  private currentSessionTitlePublisher(worktreeId: string): SessionTitlePublisher | undefined {
    const publisher = this.acceptedRendererMobileSnapshotByWorktree.get(worktreeId)?.titlePublisher
    return (
      (publisher &&
        this.graphStatus === 'ready' &&
        publisher.windowId !== HEADLESS_RUNTIME_WINDOW_ID &&
        publisher.windowId === this.authoritativeWindowId &&
        publisher.rendererGeneration === this.rendererGeneration &&
        publisher) ||
      undefined
    )
  }

  protected isSessionTitlePublisher(worktreeId: string, surfaceId: string): boolean {
    return !!(
      windowOwns(worktreeId) &&
      this.hasAuthoritativeWindow() &&
      this.currentSessionTitlePublisher(worktreeId)?.surfaceIds.has(surfaceId)
    )
  }

  protected captureSessionTitleAuthority(): SessionTitleAuthority {
    const authority = new Map<string, ReadonlySet<string>>()
    if (
      this.graphStatus !== 'ready' ||
      this.authoritativeWindowId === null ||
      this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID
    ) {
      return authority
    }
    for (const worktreeId of this.acceptedRendererMobileSnapshotByWorktree.keys()) {
      // The close callback can run after the OS window is gone; ready still names its last publication.
      const ids = this.currentSessionTitlePublisher(worktreeId)?.surfaceIds
      if (ids?.size) {
        authority.set(worktreeId, ids)
      }
    }
    return authority
  }

  /** Track only mutated worktrees when authority globals stay fixed; null falls back to full capture. */
  protected beginScopedSessionTitleAuthority(
    windowId: number,
    rendererGeneration: string | null | undefined
  ): ScopedSessionTitleAuthority | null {
    if (
      this.graphStatus !== 'ready' ||
      this.authoritativeWindowId === null ||
      this.authoritativeWindowId === HEADLESS_RUNTIME_WINDOW_ID ||
      windowId !== this.authoritativeWindowId ||
      (rendererGeneration !== undefined && rendererGeneration !== this.rendererGeneration)
    ) {
      return null
    }
    const before = new Map<string, ReadonlySet<string> | undefined>()
    return {
      record: (worktreeId) => {
        if (!before.has(worktreeId)) {
          before.set(worktreeId, this.currentSessionTitlePublisher(worktreeId)?.surfaceIds)
        }
      },
      republish: (alreadyChanged = new Set()) => {
        for (const [worktreeId, previous] of before) {
          if (alreadyChanged.has(worktreeId)) {
            continue
          }
          const next = this.currentSessionTitlePublisher(worktreeId)?.surfaceIds
          if (surfaceIdsDiffer(previous, next)) {
            // Retained rows can stay identical while their publisher stops resolving titles. Title
            // publishers are the host's windows, whose snapshots are the host's list.
            this.touchSessionTabList({ workspaceId: worktreeId, holder: undefined })
          }
        }
      }
    }
  }

  protected republishSessionTitleAuthorityChanges(
    before: SessionTitleAuthority,
    alreadyChanged: ReadonlySet<string> = new Set()
  ): void {
    const after = this.captureSessionTitleAuthority()
    for (const worktreeId of new Set([...before.keys(), ...after.keys()])) {
      if (
        !alreadyChanged.has(worktreeId) &&
        surfaceIdsDiffer(before.get(worktreeId), after.get(worktreeId))
      ) {
        // Retained rows can stay identical while their publisher stops resolving titles. Title
        // publishers are the host's windows, whose snapshots are the host's list.
        this.touchSessionTabList({ workspaceId: worktreeId, holder: undefined })
      }
    }
  }
}
