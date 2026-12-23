import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { QuiboOrgReading } from './quibo-agent-owner'
import { getQuiboOrgSnapshotRpc } from './quibo-runtime-client'
import type { QuiboMachineOverview } from './quibo-shell-types'

// Tickets keep their organisation, so an old answer stays true and few reads are enough.
const POLL_MS = 60_000

const readingKey = (computerId: string, orgName: string): string =>
  JSON.stringify([computerId, orgName])

/** The other organisations of these computers, to tell their agents apart; only the ones that answered. */
export function useQuiboOtherOrgs(
  computers: readonly QuiboMachineOverview[],
  activeOrgName: string | null,
  /** Changes when there is a new agent to place; empty when there is none. */
  agentsKey: string
): readonly QuiboOrgReading[] {
  const [byKey, setByKey] = useState<Readonly<Record<string, QuiboOrgReading>>>({})
  const wanted = useMemo(
    () =>
      activeOrgName === null
        ? []
        : computers.flatMap(({ computer, orgs }) =>
            computer.connection === 'connected'
              ? orgs
                  .filter(({ name }) => name !== activeOrgName)
                  .map(({ name }) => ({ computer, name, key: readingKey(computer.id, name) }))
              : []
          ),
    [computers, activeOrgName]
  )
  const wantedKey = agentsKey ? wanted.map(({ key }) => key).join() : ''

  const read = useEffectEvent(() => {
    for (const { computer, name, key } of wanted) {
      void getQuiboOrgSnapshotRpc(computer.target, name).then(
        (snapshot) => {
          const complete = snapshot.online && !snapshot.unread?.length
          setByKey((prev) =>
            complete || (snapshot.online && !prev[key])
              ? { ...prev, [key]: { computerId: computer.id, snapshot } }
              : prev
          )
        },
        () => {}
      )
    }
  })
  useEffect(() => {
    if (!wantedKey) {
      return
    }
    read()
    return installWindowVisibilityInterval({
      run: () => read(),
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
  }, [wantedKey, agentsKey])

  return useMemo(() => wanted.flatMap(({ key }) => byKey[key] ?? []), [wanted, byKey])
}
