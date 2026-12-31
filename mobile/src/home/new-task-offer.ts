import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'

/** What Home offers on the empty side of an opened iPhone Duo. */
export type NewTaskOffer = { onNew: () => void; /** Nothing needs you anywhere. */ calm: boolean }

let offer: NewTaskOffer | null = null
const listeners = createListenerSet()

function show(next: NewTaskOffer | null): void {
  offer = next
  listeners.notify()
}

/** Null without a computer to start one on. */
export function useOfferNewTask(onNew: (() => void) | null, calm: boolean): void {
  const latest = useRef(onNew)
  useLayoutEffect(() => {
    latest.current = onNew
  })
  const offered = onNew !== null
  useLayoutEffect(() => {
    show(offered ? { onNew: () => latest.current?.(), calm } : null)
    return () => show(null)
  }, [offered, calm])
}

export const useNewTaskOffer = (): NewTaskOffer | null =>
  useSyncExternalStore(listeners.subscribe, () => offer)
