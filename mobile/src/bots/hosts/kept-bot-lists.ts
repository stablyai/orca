import { useEffect } from 'react'
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import * as z from 'zod'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import { hostQueryKey } from '../../query/host-query-key'
import type { PersistedHostFamily } from '../../query/host-query-persistence'
import type { HostBotListing } from '../host-bot-listing'

const storedListSchema = z.discriminatedUnion('kind', [
  z.looseObject({
    kind: z.literal('listed'),
    hostId: z.string(),
    hostLabel: z.string(),
    bots: z.array(
      z.looseObject({ id: z.string(), name: z.string(), folderWorkspaceId: z.string() })
    ),
    view: z.looseObject({}),
    workspaceLineage: z.looseObject({}),
    worktreeLineage: z.looseObject({})
  }),
  z.looseObject({ kind: z.literal('update-needed'), hostId: z.string(), hostLabel: z.string() })
])

/** What a bot is doing or needs is only ever shown from a live read. */
function withoutLiveFacts(listing: HostBotListing): HostBotListing {
  if (listing.kind !== 'listed') {
    return listing
  }
  const {
    offline: _offline,
    unseen: _unseen,
    waits: _waits,
    needsYou: _needsYou,
    needsYouChangeInMs: _needsYouChangeInMs,
    pairedServerAskBotIds: _pairedServerAskBotIds,
    links: _links,
    accessRequests: _accessRequests,
    ownChats: _ownChats,
    othersWork: _othersWork,
    ...kept
  } = listing
  return kept
}

/** The bots a computer's list last drew, so it opens with its Bots section already in place. */
export const keptBotListsFamily: PersistedHostFamily<HostBotListing[]> = {
  family: 'bots.lastLists',
  persist: {
    version: 1,
    dataSchema: z.array(
      z.custom<HostBotListing>((listing) => storedListSchema.safeParse(listing).success)
    ),
    strip: (listings) => listings.map(withoutLiveFacts)
  }
}

/** The bots and rooms it last drew, by row: their order, and which a capped list showed, never why. */
export const keptBotRowsFamily: PersistedHostFamily<{ order: string[]; capped: string[] }> = {
  family: 'bots.lastRows',
  persist: {
    version: 1,
    dataSchema: z.object({ order: z.array(z.string()), capped: z.array(z.string()) })
  }
}

export const keptBotsKey = (family: { family: string }, hostId: string) =>
  hostQueryKey(hostId, family.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT)

/** What a computer's list last kept, or null. */
export function keptBots<TData>(
  queryClient: QueryClient,
  family: PersistedHostFamily<TData>,
  hostId: string | undefined
): TData | null {
  return (hostId && queryClient.getQueryData<TData>(keptBotsKey(family, hostId))) || null
}

/** Keeps `value` for the computer's next open; null while no live read has given one. */
export function useKeepBots<TData>(
  family: PersistedHostFamily<TData>,
  hostId: string | undefined,
  value: TData | null
): void {
  const queryClient = useQueryClient()
  useQuery({
    queryKey: keptBotsKey(family, hostId ?? ''),
    queryFn: skipToken,
    meta: { streamBacked: true, persist: family.persist },
    enabled: !!hostId,
    gcTime: 30 * 60_000,
    notifyOnChangeProps: []
  })
  useEffect(() => {
    if (hostId && value) {
      // Stripped here too: a later open in this session reads the copy in memory.
      const kept = family.persist?.strip?.(value) ?? value
      queryClient.setQueryData<unknown>(keptBotsKey(family, hostId), kept)
    }
  }, [queryClient, family, hostId, value])
}
