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
  sourceWindowKey: string
): Promise<void> {
  const moved = (): boolean => claims.every((claim) => ownerOf(claim) !== sourceWindowKey)
  return new Promise((resolve) => {
    if (moved()) {
      resolve()
      return
    }
    const unsubscribe = subscribeWindowOwnershipSnapshot(() => {
      if (moved()) {
        unsubscribe()
        resolve()
      }
    })
    window.setTimeout(unsubscribe, WINDOW_DROP_ANSWER_LIMIT_MS)
  })
}

/** Settles with `answer`, or without it once it can no longer be coming. */
export function withinAnswerLimit(answer: Promise<void>): Promise<void> {
  return new Promise((settle) => {
    const limit = window.setTimeout(settle, WINDOW_DROP_ANSWER_LIMIT_MS)
    void answer.then(settle).then(() => window.clearTimeout(limit))
  })
}
