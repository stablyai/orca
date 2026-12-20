// The room composer's agent switcher, for the one bot that would answer. A room post carries no pick,
// so the host keeps it on that bot's member chat and the post waits until it is saved there.
import { useCallback, useMemo, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupDraftAudience } from '../../../../shared/bots/bot-group-mentions'
import type { NativeChatHarnessSwitchControl } from '../native-chat/session/options/structured/use-native-chat-harness-switch'
import type { BotGroupSession } from './BotGroupSessionReader'

/** One member chat's latest pick, as it is saved. */
type PickSave = {
  /** The agent the chat was on before this pick, which it stays on if the pick fails. */
  fromAgent: string
  /** Resolves with the host's answer, or at once when a newer pick replaces this one. */
  done: Promise<boolean>
  replace: () => void
  settled: boolean
}

/** The picks still being saved, or null when there are none; rejects with the words to show when
 *  one fails. */
export type BotGroupPicksSaved = () => Promise<void> | null

export function useBotGroupAgentPick(
  worktreeId: string | undefined,
  chosen: Pick<BotGroupSession, 'sessionId' | 'harnessSwitch'> | undefined
): {
  harnessSwitch: NativeChatHarnessSwitchControl | null
  /** Called as a post starts, for the bots it addresses: a pick that had already failed by then
   *  is back on the old agent and holds nothing, while one that fails later stops the post. */
  watchPicks: (text: string, group: BotGroup, bots: readonly Bot[]) => BotGroupPicksSaved
} {
  const t = useTranslate()
  const savesRef = useRef(new Map<string, PickSave>())
  const control = chosen?.harnessSwitch ?? null
  const sessionId = chosen?.sessionId
  const harnessSwitch = useMemo(() => {
    if (!control || sessionId === undefined) {
      return null
    }
    const { selectedAgent, switchTo } = control
    return {
      ...control,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo: (...pick: Parameters<typeof switchTo>): Promise<boolean> => {
        const saved = switchTo(...pick).catch(() => false)
        let replace = (): void => {}
        const replaced = new Promise<boolean>((resolve) => {
          replace = () => resolve(true)
        })
        const save: PickSave = {
          fromAgent: selectedAgent,
          done: Promise.race([saved, replaced]),
          replace,
          settled: false
        }
        void saved.then(() => {
          save.settled = true
        })
        savesRef.current.get(sessionId)?.replace()
        savesRef.current.set(sessionId, save)
        return saved
      }
    }
  }, [control, sessionId, worktreeId])
  const watchPicks = useCallback(
    (text: string, group: BotGroup, bots: readonly Bot[]): BotGroupPicksSaved => {
      const audience = botGroupDraftAudience(text, group, bots)
      const addressed =
        audience === 'invalid'
          ? []
          : group.members.filter((member) => audience.ids.includes(member.botId))
      const latest = (): PickSave[] =>
        addressed.flatMap((member) => savesRef.current.get(member.sessionId) ?? [])
      const passed = new Set(latest().filter((save) => save.settled))
      const next = (): PickSave | undefined => latest().find((save) => !passed.has(save))
      const settle = async (): Promise<void> => {
        for (let save = next(); save; save = next()) {
          const saved = await save.done
          if (!saved && latest().includes(save)) {
            throw new Error(
              t(
                'components.native-chat.failureWords.agentSwitchFailed',
                "Couldn't switch agents, so this chat stays on {{agent}}.",
                { agent: structuredAgentLabel(save.fromAgent) }
              )
            )
          }
          passed.add(save)
        }
      }
      return () => (next() ? settle() : null)
    },
    [t]
  )
  return { harnessSwitch, watchPicks }
}
