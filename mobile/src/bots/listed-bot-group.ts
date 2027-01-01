// A group as the list row that opens its room shows it, kept on the phone: a room is a page of its own, so
// this is how it has its name and faces before it is read.
import { skipToken, useQuery, type QueryClient } from '@tanstack/react-query'
import * as z from 'zod'
import type { BotGroup } from '../../../src/shared/bots/groups/bot-group'
import { BotGroupSchema } from '../../../src/shared/bots/groups/bot-group-schema'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import { isRecord } from '../../../src/shared/validation/record'
import { hostQueryKey, type HostQueryKey } from '../query/host-query-key'
import { hostQueryPersistenceOf, type PersistedHostFamily } from '../query/host-query-persistence'
import { botGroupRouteHref, type BotGroupRoomPlace } from './bot-group-room-host'
import type { mobileBotGroupFaces } from './host-bot-row-facts'

export type ListedBotGroup = {
  group: BotGroup
  faces: Readonly<ReturnType<typeof mobileBotGroupFaces>>
}

const listedGroupFamily: PersistedHostFamily<ListedBotGroup> = {
  family: 'bots.groups.listed',
  persist: {
    version: 1,
    dataSchema: z.object({
      group: BotGroupSchema,
      faces: z.array(z.custom<ListedBotGroup['faces'][number]>(isRecord))
    })
  }
}

const listedGroupQuery = (place: BotGroupRoomPlace) => ({
  queryKey: hostQueryKey(
    place.pairedHostId,
    listedGroupFamily.family,
    { exec: place.executionHost ?? LOCAL_EXECUTION_HOST_ID },
    { group: place.groupId }
  ),
  meta: { streamBacked: true, persist: listedGroupFamily.persist }
})

export function openListedBotGroup(
  queryClient: QueryClient,
  router: { push: (href: string) => void },
  row: ListedBotGroup & Omit<BotGroupRoomPlace, 'groupId'>
): void {
  const { pairedHostId, executionHost, group, faces } = row
  const place = { pairedHostId, executionHost, groupId: group.id }
  void queryClient
    .fetchQuery({ ...listedGroupQuery(place), queryFn: () => ({ group, faces }), staleTime: 0 })
    .catch(() => {})
  // Written now, not at the next quiet moment: the room's page reads it as it starts.
  setTimeout(() => void hostQueryPersistenceOf(queryClient, pairedHostId)?.flush())
  router.push(botGroupRouteHref(pairedHostId, group.id, executionHost))
}

export function useListedBotGroup(place: BotGroupRoomPlace): ListedBotGroup | null {
  return (
    useQuery<ListedBotGroup, Error, ListedBotGroup, HostQueryKey>({
      ...listedGroupQuery(place),
      queryFn: skipToken,
      notifyOnChangeProps: ['data']
    }).data ?? null
  )
}
