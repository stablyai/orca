// The room composer's agent switcher, for the one bot that would answer. A room post carries no pick,
// so the host keeps it on that bot's member chat and the post waits until it is saved there.
import { useCallback, useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import { botGroupDraftAudience } from '../../../../../shared/bots/groups/bot-group-mentions'
import type { NativeChatHarnessSwitchControl } from '../../native-chat/session/options/structured/use-native-chat-harness-switch'
import { nextPickMade, type PickSave, trackPickSave, watchPickSaves } from './bot-group-pick-saves'
import type { BotGroupSession } from './BotGroupSessionReader'

/** The picks still being saved, or null when there are none; rejects with the words to show when
 *  one fails. With `watching`, picks made later count too, for as long as it holds. */
export type BotGroupPicksSaved = (watching?: () => boolean) => Promise<void> | null

export function useBotGroupAgentPick(
  hostId: string | undefined,
  worktreeId: string | undefined,
  chosen: Pick<BotGroupSession, 'sessionId' | 'harnessSwitch'> | undefined
): {
  harnessSwitch: NativeChatHarnessSwitchControl | null
  /** Called as a post starts, for the bots it addresses: a pick that had already failed by then
   *  is back on the old agent and holds nothing, while one that fails later stops the post. */
  watchPicks: (
    text: string,
    images: number,
    group: BotGroup,
    bots: readonly Bot[]
  ) => BotGroupPicksSaved
} {
  const t = useTranslate()
  const control = chosen?.harnessSwitch ?? null
  const sessionId = chosen?.sessionId
  const harnessSwitch = useMemo(() => {
    if (!control || hostId === undefined || sessionId === undefined) {
      return null
    }
    const { activeAgent, confirmedAgent = activeAgent, switchTo } = control
    return {
      ...control,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo: (...pick: Parameters<typeof switchTo>): Promise<boolean> => {
        const saved = switchTo(...pick).catch(() => false)
        trackPickSave({ hostId, sessionId }, { picked: pick[0], confirmed: confirmedAgent }, saved)
        return saved
      }
    }
  }, [control, hostId, sessionId, worktreeId])
  const watchPicks = useCallback(
    (text: string, images: number, group: BotGroup, bots: readonly Bot[]): BotGroupPicksSaved => {
      const audience = botGroupDraftAudience(text, group, bots, images > 0)
      const addressed =
        audience === 'invalid'
          ? []
          : group.members.filter((member) => audience.ids.includes(member.botId))
      const latest = watchPickSaves(
        addressed.map(({ sessionId }) => ({ hostId: group.hostId, sessionId }))
      )
      const passed = new Set<PickSave>()
      const pending = (): PickSave[] => latest().filter((save) => !passed.has(save))
      const settle = async (watching = () => false): Promise<void> => {
        for (let saves = pending(); saves.length > 0 || watching(); saves = pending()) {
          // Whichever settles first, so one bot's slow save never hides another's failure.
          const settled = await Promise.race([
            ...saves.map(async (save) => ({ save, saved: await save.done })),
            nextPickMade()
          ])
          if (!settled) {
            continue
          }
          const { save, saved } = settled
          if (!saved && latest().includes(save)) {
            throw new Error(
              t(
                'components.native-chat.failureWords.agentSwitchFailed',
                "Couldn't switch agents, so this chat stays on {{agent}}.",
                { agent: structuredAgentLabel(save.kept.agent) }
              )
            )
          }
          passed.add(save)
        }
      }
      return (watching) => (watching || pending().length > 0 ? settle(watching) : null)
    },
    [t]
  )
  return { harnessSwitch, watchPicks }
}
