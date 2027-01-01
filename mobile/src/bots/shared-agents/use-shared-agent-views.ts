// The agents shared with a paired computer's account, as this phone reaches them, kept current.
// Native screens read the phone's owner directly; a computer's pages ask their shell
// (use-shared-agent-views.web.ts).
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { SharedBotHostView } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { SharedBotPhoneEnded } from '#shared/bots/sharing/bot-share-phone'
import type { BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import { watchPhoneSharedAgents } from './phone-shared-agent-watch'
import { phoneSharedAgents } from './phone-shared-agents'

/** Null until the phone's shared agents are read, or where nothing serves them. */
export function useSharedAgentViews(pairedHostId: string): readonly SharedBotHostView[] | null {
  const [views, setViews] = useState<{ hostId: string; views: SharedBotHostView[] } | null>(null)
  useEffect(() => {
    const stop = phoneSharedAgents().watch(pairedHostId, (next) =>
      setViews({ hostId: pairedHostId, views: next })
    )
    return () => stop()
  }, [pairedHostId])
  return views?.hostId === pairedHostId ? views.views : null
}

/** Why the agent is no longer shared, where its computer knows. */
export function useSharedAgentOwnerLeft(
  pairedHostId: string,
  environmentId: string
): BotOwnerLeft | undefined {
  const [ended, setEnded] = useState<readonly SharedBotPhoneEnded[]>([])
  useEffect(
    () =>
      watchPhoneSharedAgents(
        phoneSharedAgents(),
        () => phoneSharedAgents().endedAgents(pairedHostId),
        setEnded
      ),
    [pairedHostId]
  )
  return ended.find((agent) => agent.environmentId === environmentId)?.ownerLeft
}

/** Whether `pairedHostId` offers team sharing; fails closed to false while unknown or offline. */
export function useMobileTeamSharingOffered(pairedHostId: string | undefined): boolean {
  const subscribe = useCallback(
    (listener: () => void) => (pairedHostId ? phoneSharedAgents().onChanged(listener) : () => {}),
    [pairedHostId]
  )
  return useSyncExternalStore(
    subscribe,
    () => (pairedHostId ? phoneSharedAgents().isSharingOffered(pairedHostId) : false),
    () => false
  )
}

/** Holds a refused message again; false when it couldn't be. */
export function useSharedAgentSendAgain(
  pairedHostId: string
): (environmentId: string, clientMessageId: string) => Promise<boolean> {
  return useCallback(
    async (environmentId, clientMessageId) => {
      const agents = phoneSharedAgents()
      await agents.ready()
      const agent = agents.find(pairedHostId, environmentId)
      return agent ? await agents.sendAgain(agent, clientMessageId) : false
    },
    [pairedHostId]
  )
}
