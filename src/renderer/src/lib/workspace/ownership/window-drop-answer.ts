import type { WindowDropHighlightItem } from '../../../../../shared/window-ownership/window-ownership-contracts'
import {
  ownerWindowKeyOfProject,
  ownerWindowKeyOfWorkspace,
  subscribeWindowOwnershipSnapshot
} from './window-ownership-client'

/** Past main's own limit for a window that never opens, so only a lost answer gets here. */
export const WINDOW_DROP_ANSWER_LIMIT_MS = 12_000

function ownerOf(claim: WindowDropHighlightItem['claim']): string {
  return claim.kind === 'project'
    ? ownerWindowKeyOfProject(claim.hostId, claim.repoId)
    : ownerWindowKeyOfWorkspace(
        claim.kind === 'bot' ? claim.homeWorkspaceKey : claim.workspaceKey,
        claim.hostId
      )
}

/** Main's reply can overtake the ownership update that takes the moved rows out of this window's list. */
export function untilOwnedElsewhere(
  claims: readonly WindowDropHighlightItem['claim'][],
  sourceWindowKey: string,
  deadline: AbortSignal
): Promise<void> {
  const moved = (): boolean => claims.every((claim) => ownerOf(claim) !== sourceWindowKey)
  return new Promise((resolve) => {
    const finish = (): void => {
      unsubscribe()
      resolve()
    }
    const unsubscribe = subscribeWindowOwnershipSnapshot(() => moved() && finish())
    deadline.addEventListener('abort', finish, { once: true })
    if (deadline.aborted || moved()) {
      finish()
    }
  })
}

export type DropPointerEvent = Pick<
  PointerEvent,
  'pointerType' | 'clientX' | 'clientY' | 'screenX' | 'screenY'
>

export type WindowDrop = {
  /** Can be far from the last move. */
  readonly releasedAt: DropPointerEvent
  /** Resolves once the move is on its way to main; never does when there is none to make. */
  readonly sent: Promise<void>
  /** Never rejects: main has moved the items, or they stay, or no answer came in time. */
  readonly settled: Promise<void>
}

/** Runs a drop under one deadline; `run` must not reject. */
export function startWindowDrop(
  releasedAt: DropPointerEvent,
  run: (deadline: AbortSignal, onSent: () => void) => Promise<void>
): WindowDrop {
  const expiry = new AbortController()
  const sent = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  const limit = window.setTimeout(() => {
    expiry.abort()
    settled.resolve()
  }, WINDOW_DROP_ANSWER_LIMIT_MS)
  void run(expiry.signal, sent.resolve).then(() => {
    window.clearTimeout(limit)
    settled.resolve()
  })
  return { releasedAt, sent: sent.promise, settled: settled.promise }
}
