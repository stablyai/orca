// A computer's page reads its shared agents from its shell, which reaches them over the phone's own
// links: a watch the shell answers on each change, and its verb to send a refused message again. An
// older shell grants no verb and serves no watch, so the page lists none.
import { useCallback, useEffect, useState } from 'react'
import type * as z from 'zod'
import type { BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import type { SharedBotHostView } from '#shared/bots/shared-with-me/shared-bot-hosts'
import {
  BRIDGE_SHARED_AGENTS_VERB,
  SHARED_AGENTS_WATCH_METHOD,
  sharedAgentsResultSchema,
  sharedAgentsWatchEventSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-shared-agents-verb'
import { usePageBridgeClientIfPresent } from '../../transport/connection/client-context.web'

type WatchEvent = z.infer<typeof sharedAgentsWatchEventSchema>

/** The shell's last word on its shared agents; null until it gives one, or where it serves none. */
function useSharedAgentsWatch(): WatchEvent | null {
  const client = usePageBridgeClientIfPresent()
  const served =
    client?.getShellSession()?.grants.native.includes(BRIDGE_SHARED_AGENTS_VERB) === true
  const [views, setViews] = useState<WatchEvent | null>(null)
  useEffect(() => {
    if (!client || !served) {
      return
    }
    return client.subscribe(SHARED_AGENTS_WATCH_METHOD, {}, (data) => {
      const event = sharedAgentsWatchEventSchema.safeParse(data).data
      if (event) {
        setViews(event)
      }
    })
  }, [client, served])
  return served ? views : null
}

export function useSharedAgentViews(_pairedHostId: string): readonly SharedBotHostView[] | null {
  return useSharedAgentsWatch()?.hosts ?? null
}

/** Why the agent is no longer shared, where the phone knows. */
export function useSharedAgentOwnerLeft(
  _pairedHostId: string,
  environmentId: string
): BotOwnerLeft | undefined {
  return useSharedAgentsWatch()?.ended?.find((agent) => agent.environmentId === environmentId)
    ?.ownerLeft
}

/** Whether `pairedHostId` offers team sharing; fails closed to false on web pages. */
export function useMobileTeamSharingOffered(_pairedHostId: string | undefined): boolean {
  return false
}

export function useSharedAgentSendAgain(
  _pairedHostId: string
): (environmentId: string, clientMessageId: string) => Promise<boolean> {
  const client = usePageBridgeClientIfPresent()
  return useCallback(
    async (environmentId, clientMessageId) => {
      if (!client) {
        return false
      }
      const reply = await client
        .callNativeVerb(BRIDGE_SHARED_AGENTS_VERB, {
          action: 'sendAgain',
          environmentId,
          clientMessageId
        })
        .catch(() => null)
      return sharedAgentsResultSchema.safeParse(reply?.result).data?.sent === true
    },
    [client]
  )
}
