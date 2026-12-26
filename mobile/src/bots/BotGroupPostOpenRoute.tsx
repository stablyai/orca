import { useCallback, type ReactNode } from 'react'
import type { BotGroupPostLink } from '../../../src/shared/bots/groups/bot-group-post-link'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { BotGroupPostOpenContext } from '../components/markdown/links/bot-group-post-links'
import { useRouteHandoff } from '../navigation/route-handoff'
import { botGroupRouteHref } from './bot-group-room-host'

/** Links to a room's post open that room on this route's computer. */
export function BotGroupPostOpenRoute({
  hostId,
  executionHost,
  children
}: {
  hostId: string
  executionHost: ExecutionHostId | undefined
  children: ReactNode
}) {
  const router = useRouteHandoff()
  const open = useCallback(
    ({ groupId, threadId, postId }: BotGroupPostLink) =>
      router.push(botGroupRouteHref(hostId, groupId, executionHost, threadId, postId)),
    [router, hostId, executionHost]
  )
  return <BotGroupPostOpenContext value={open}>{children}</BotGroupPostOpenContext>
}
