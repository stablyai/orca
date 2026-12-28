import { useLayoutEffect, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { prepareLiveScrollCommit } from './live-scroll-adjustment'

/** Call before the virtualizer's hook, whose effect must run second; set the ref to its instance. */
export function useLiveScrollCommit(
  virtualizerRef: RefObject<Virtualizer<HTMLDivElement, Element> | null>
): void {
  useLayoutEffect(() => {
    if (virtualizerRef.current) {
      prepareLiveScrollCommit(virtualizerRef.current)
    }
  })
}
