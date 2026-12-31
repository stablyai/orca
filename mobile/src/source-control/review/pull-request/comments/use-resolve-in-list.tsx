import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  getPRCommentGroupId,
  getPRCommentGroupRoot,
  type PRCommentGroup
} from '#shared/source-control/review-comments/pr-comment-groups'
import { TransientToast, useTransientToast } from '../../../../components/feedback/TransientToast'
import { ArrivalFade } from '../../../../components/motion/ArrivalFade'
import { AutoHeight } from '../../../../components/motion/AutoHeight'
import { CONTENT_RESIZE_MS } from '../../../../components/motion/content-resize-motion'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { LEAVE_MS, LeavingFileRow } from '../../../changes/file-row-moves'
import type { PrThreadActions } from './PrThreadRow'

// Past the gap closing, so a double tap's second half is over too.
const REST_MS = 300

/** A thread on its way out of the list (drawn as it was) or back into it. */
type Move = { group: PRCommentGroup; leaving: boolean }

/** Resolving from the list: the thread closes where it was, a toast can undo it, and a refusal puts it back. */
export function useResolveInList(
  actions: PrThreadActions | undefined,
  ready: boolean,
  groups: readonly PRCommentGroup[]
) {
  const t = useMobileTranslation()
  const toast = useTransientToast()
  const [moves, setMoves] = useState<ReadonlyMap<string, Move>>(() => new Map())
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const moving = useRef({ from: 0, until: 0 })
  useEffect(() => {
    const running = timers.current
    return () => running.forEach(clearTimeout)
  }, [])

  const placeOf = (group: PRCommentGroup) =>
    groups.findIndex((other) => getPRCommentGroupId(other) === getPRCommentGroupId(group))
  const move = (group: PRCommentGroup, leaving: boolean) => {
    const id = getPRCommentGroupId(group)
    const ms = leaving ? LEAVE_MS : CONTENT_RESIZE_MS
    const started = { group, leaving }
    moving.current = { from: placeOf(group), until: Date.now() + REST_MS }
    setMoves((current) => new Map(current).set(id, started))
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setMoves((current) => new Map([...current].filter(([, other]) => other !== started)))
    }, ms)
    timers.current.add(timer)
  }

  const toggleResolve = async (group: PRCommentGroup): Promise<boolean> => {
    if (!actions || !ready) {
      return false
    }
    // While a gap closes the rows below slide under the finger: a tap there was meant for the row that left.
    if (Date.now() < moving.current.until && placeOf(group) >= moving.current.from) {
      return false
    }
    move(group, true)
    const root = getPRCommentGroupRoot(group)
    const done = await actions.toggleResolve(root)
    if (!done) {
      move(group, false)
    } else if (root.isResolved !== true) {
      toast.showToast({
        message: t('pullRequest.screens.resolved', 'Resolved'),
        action: {
          label: t('pullRequest.commentCard.unresolve', 'Unresolve'),
          onPress: () => {
            move(group, false)
            void actions.toggleResolve({ ...root, isResolved: true })
          }
        }
      })
    }
    return done
  }

  return {
    toast: <TransientToast message={toast.message} action={toast.action} bottomInset={0} />,
    drawn: (group: PRCommentGroup): PRCommentGroup => {
      const moving = moves.get(getPRCommentGroupId(group))
      return moving?.leaving ? moving.group : group
    },
    /** A row's actions here: it answers by leaving, so it never shows Resolve as busy. */
    actionsFor: (group: PRCommentGroup): PrThreadActions | undefined =>
      actions && {
        ...actions,
        toggleResolve: () => toggleResolve(group),
        isResolveBusy: () => false
      },
    frame: (group: PRCommentGroup, row: ReactNode): ReactNode => {
      const moving = moves.get(getPRCommentGroupId(group))
      if (!moving) {
        return row
      }
      return moving.leaving ? (
        <LeavingFileRow>{row}</LeavingFileRow>
      ) : (
        <AutoHeight startCollapsed>
          <ArrivalFade animate>{row}</ArrivalFade>
        </AutoHeight>
      )
    }
  }
}
