import { useEffect, useEffectEvent } from 'react'
import { z } from 'zod'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { LOCAL_ID } from './quibo-fleet-view'
import type { QuiboMachineOverview } from './quibo-shell-types'

const ChangeSchema = z.object({ type: z.literal('changed') })

/** Reads once now and once more for anything that changed meanwhile, never twice at a time. */
function oneAtATime(read: () => Promise<void>): () => void {
  let running = false
  let again = false
  const run = async (): Promise<void> => {
    again = true
    if (running) {
      return
    }
    running = true
    while (again) {
      again = false
      await read().catch(() => {})
    }
    running = false
  }
  return () => void run()
}

/**
 * Reads a computer again the moment its engine reports a change. The poll stays for computers that
 * are too old for this, and for what no engine reports.
 */
export function useQuiboLiveChanges(
  fleet: readonly QuiboMachineOverview[],
  orgName: string | null,
  onChange: (computerId: string) => Promise<void>
): void {
  const change = useEffectEvent(onChange)
  const watched = JSON.stringify(
    fleet
      .filter(
        ({ computer, orgs }) =>
          computer.connection === 'connected' && orgs.some(({ name }) => name === orgName)
      )
      .map(({ computer }) => computer.id)
      .sort()
  )
  useEffect(() => {
    if (orgName === null) {
      return
    }
    let current = true
    const stops: (() => void)[] = []
    for (const id of z.array(z.string()).parse(JSON.parse(watched))) {
      const read = oneAtATime(async () => {
        if (current) {
          await change(id)
        }
      })
      void subscribeRuntimeRpc(
        id === LOCAL_ID ? { kind: 'local' } : { kind: 'environment', environmentId: id },
        'quibo.watchOrg',
        { orgName },
        {
          onEvent: (result) => {
            if (current && ChangeSchema.safeParse(result).success) {
              read()
            }
          },
          // An older computer does not have this call; the poll reads it.
          onError: () => {},
          onClose: () => {}
        }
      ).then(
        ({ unsubscribe }) => (current ? stops.push(unsubscribe) : unsubscribe()),
        () => {}
      )
    }
    return () => {
      current = false
      stops.forEach((stop) => stop())
    }
  }, [watched, orgName])
}
