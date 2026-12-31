import { useLayoutEffect, useSyncExternalStore } from 'react'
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
  useLayoutEffect(() => {
    show(onNew && { onNew, calm })
    return () => show(null)
  }, [onNew, calm])
}

export const useNewTaskOffer = (): NewTaskOffer | null =>
  useSyncExternalStore(listeners.subscribe, () => offer)
