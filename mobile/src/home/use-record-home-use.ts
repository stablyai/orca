import * as z from 'zod'
import { useEffect, useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'
import { hostObserverOptions, defineHostQuery } from '../query/host-query'
import { connectionHostSettingsRead } from '../query/host-settings-query'
import { settingsSignal } from '../query/settings-query-signal'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { recordHomeUse } from './tabs/home-tab-order'
import type { MobileHomeData } from './use-mobile-home-data'

const readTasksSetting = connectionHostSettingsRead(
  bindDeferredRpcOperation(
    defineRpcOperation({
      name: 'settings.home-shows-tasks',
      method: 'settings.get',
      acceptance: 'success-result-or-skip',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant(
        'shows-tasks',
        z.object({ settings: z.object({ showTasksButton: z.unknown().optional() }) })
      )
    })
  ),
  'in-flight'
)

/** Whether the computer shows Tasks in its sidebar; one too old to say has it on, as desktop does by default. */
const showsTasksQuery = defineHostQuery({
  family: 'settings.homeShowsTasks',
  staleTime: 60_000,
  signal: settingsSignal(['showTasksButton']),
  fetch: async (client, _target, _input: typeof NO_HOST_LIST_INPUT): Promise<boolean> => {
    const reply = readTasksSetting.interpret(await readTasksSetting.request(client))
    return !reply.accepted || reply.value.settings.showTasksButton !== false
  }
})

/** True or false once it is certain; null while a computer that may have bots hasn't answered. */
function usesBots({ bots, connectedHosts }: MobileHomeData): boolean | null {
  if (bots.rows.length > 0) {
    return true
  }
  const answered =
    bots.firstListed &&
    !bots.awaiting &&
    connectedHosts.length > 0 &&
    bots.unavailable.every(({ reason }) => reason === 'off' || reason === 'update')
  return answered ? false : null
}

/** Tells the tab bar what the owner uses, for the order it takes until they arrange it. */
export function useRecordHomeUse(data: MobileHomeData): void {
  const bots = usesBots(data)
  const { connectedHosts, allClients, homeFocused } = data
  const queries = useMemo(
    () =>
      connectedHosts.map(({ id }) =>
        hostObserverOptions(
          showsTasksQuery,
          allClients.find(({ hostId }) => hostId === id)?.client ?? null,
          id,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      ),
    [connectedHosts, allClients]
  )
  const tasks = useQueries({
    queries,
    combine: (results) =>
      results.some(({ data: shows }) => shows === true)
        ? true
        : results.length > 0 && results.every(({ data: shows }) => shows === false)
          ? false
          : null,
    subscribed: homeFocused
  })
  useEffect(() => {
    if (bots !== null && tasks !== null) {
      recordHomeUse({ bots, tasks })
    }
  }, [bots, tasks])
}
