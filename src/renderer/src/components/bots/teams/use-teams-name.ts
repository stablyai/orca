// Whether Teams still shows a bot's old name, or has it without files: asked when its page or list opens and on a rename, never in a loop.
import { useContext, useEffect, useState } from 'react'
import { botTeamsCalls } from '@/lib/bot-connector-host-calls'
import { BotConnectorPageShown, BotConnectorRowKey } from '@/lib/bots/settings/bot-connector-page'
import { askOfTeams } from '@/lib/bots/connectors/bot-teams-state'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'

/** `updated`: Teams shows today's name since it was last seen with an old one, until that was read. */
type TeamsNameShown = 'old' | 'updated' | null

// Kept over restarts: an admin may take days.
const wasOldKey = (bot: Bot, companyId: string): string =>
  `orca.bots.teamsOldName.v1.${botRefKey(bot)}.${companyId}`

function noteName(key: string, current: boolean | null): TeamsNameShown {
  try {
    if (current === false) {
      localStorage.setItem(key, '1')
    }
    return current === false ? 'old' : current && localStorage.getItem(key) ? 'updated' : null
  } catch {
    return current === false ? 'old' : null
  }
}

/** `asking`: the company's Teams has the app. */
export function useTeamsName(
  bot: Bot,
  companyId: string,
  asking: boolean
): { shown: TeamsNameShown; filesNeedUpdate: boolean; read: () => void } {
  const { hostId, id: botId, name } = bot
  const key = wasOldKey(bot, companyId)
  const [answer, setAnswer] = useState<{
    of: string
    shown: TeamsNameShown
    filesNeedUpdate: boolean
  } | null>(null)
  const of = `${key} ${name}`
  // The card stays mounted: each time its list or its own page opens it asks again, and never behind another's.
  const page = useContext(BotConnectorPageShown)
  const onPage = page === useContext(BotConnectorRowKey)
  const seen = asking && (onPage || !page)
  useEffect(() => {
    if (!seen) {
      return undefined
    }
    let gone = false
    void askOfTeams(hostId, () => botTeamsCalls(hostId).name({ botId, companyId })).then(
      (result) => {
        if (gone) {
          return
        }
        if (result.ok) {
          const { current, filesNeedUpdate = false } = result.value
          setAnswer({ of, shown: noteName(key, current), filesNeedUpdate })
        } else {
          // It may have been uploaded since, so nobody is asked for it again on an old answer.
          setAnswer((last) => last && { ...last, filesNeedUpdate: false })
        }
      }
    )
    return () => void (gone = true)
  }, [seen, hostId, botId, companyId, key, of, onPage])
  const now = asking && answer?.of === of ? answer : null
  return {
    shown: now?.shown ?? null,
    filesNeedUpdate: now?.filesNeedUpdate ?? false,
    read: () => {
      setAnswer(answer && { ...answer, shown: null })
      try {
        localStorage.removeItem(key)
      } catch {
        // Without storage nothing was kept.
      }
    }
  }
}
