import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceStatus } from '#shared/worktree/types'

const NO_LANES: ReadonlySet<WorkspaceStatus> = new Set()

/** The mounted lanes that may show their cards: one more per frame, so opening a full board stays smooth. */
export function useLanesWithCards(
  virtualStatusIds: readonly WorkspaceStatus[],
  renderCards: boolean
): ReadonlySet<WorkspaceStatus> {
  const [renderedLaneIds, setRenderedLaneIds] = useState<ReadonlySet<WorkspaceStatus>>(NO_LANES)
  const renderedLaneIdsRef = useRef(renderedLaneIds)
  const renderCardsRef = useRef(renderCards)
  useLayoutEffect(() => {
    renderedLaneIdsRef.current = renderedLaneIds
    renderCardsRef.current = renderCards
  }, [renderCards, renderedLaneIds])
  const mountedLaneIds = useMemo(() => new Set(virtualStatusIds), [virtualStatusIds])
  const mountedLaneIdsRef = useRef<ReadonlySet<WorkspaceStatus>>(mountedLaneIds)
  useLayoutEffect(() => {
    mountedLaneIdsRef.current = mountedLaneIds
  }, [mountedLaneIds])
  useEffect(() => {
    if (!renderCards) {
      setRenderedLaneIds(NO_LANES)
      return
    }
    const missingIds = virtualStatusIds.filter((id) => !renderedLaneIdsRef.current.has(id))
    setRenderedLaneIds((current) => {
      const retained = new Set(Array.from(current).filter((id) => mountedLaneIds.has(id)))
      return retained.size === current.size ? current : retained
    })
    let nextIndex = 0
    let frameId = 0
    const renderNextLane = (): void => {
      const statusId = missingIds[nextIndex]
      nextIndex += 1
      if (!statusId) {
        return
      }
      startTransition(() => {
        setRenderedLaneIds((current) => {
          if (!renderCardsRef.current || !mountedLaneIdsRef.current.has(statusId)) {
            return current
          }
          return new Set(current).add(statusId)
        })
      })
      if (nextIndex < missingIds.length) {
        frameId = window.requestAnimationFrame(renderNextLane)
      }
    }
    if (missingIds.length > 0) {
      frameId = window.requestAnimationFrame(renderNextLane)
    }
    return () => window.cancelAnimationFrame(frameId)
  }, [mountedLaneIds, renderCards, virtualStatusIds])

  return renderedLaneIds
}
