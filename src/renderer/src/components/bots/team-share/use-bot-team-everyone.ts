// "Everyone on the team" for one bot: what its host last knew at once, then as the team reads now.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { Bot } from '#shared/bot-types'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import { botRefKey } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botErrorMessage } from '../core/bot-presentation'
import { callBotTeamEveryone } from './bot-team-share-rpc'
import { NewestAnswer } from './newest-answer'

export type BotTeamEveryoneRow = BotTeamEveryoneView & {
  saving: boolean
  onSwitch: (on: boolean) => void
}

/** The team is its owner's to give. Null where there is no such row, and until the host first answers. `readsTeam` for a window with
 *  the switch: opening it checks the team, which asks Orca Cloud. */
export function useBotTeamEveryone(bot: Bot, readsTeam: boolean): BotTeamEveryoneRow | null {
  const [shown, setShown] = useState<{ of: string; view: BotTeamEveryoneView | null } | null>(null)
  const [saving, setSaving] = useState(false)
  const [answers] = useState(() => new NewestAnswer())
  const { id, hostId } = bot
  const key = botRefKey(bot)
  const owners = !bot.shareViewer
  useEffect(() => {
    if (!owners) {
      return undefined
    }
    const read = (): void => {
      const mayShow = answers.ask()
      callBotTeamEveryone({ id, hostId }, {}).then(
        (view) => mayShow() && setShown({ of: key, view }),
        () => mayShow() && setShown({ of: key, view: null })
      )
    }
    read()
    // Switched in another window, a new list, a pause: the host says so, and has the answer itself.
    return onBotsChanged(read, hostId, { botId: id, kinds: ['bot'] })
  }, [answers, id, hostId, key, owners])
  useEffect(() => {
    if (readsTeam && owners) {
      const mayShow = answers.ask()
      callBotTeamEveryone({ id, hostId }, { refresh: true }).then(
        (view) => mayShow() && setShown({ of: key, view }),
        () => {}
      )
    }
  }, [answers, id, hostId, key, readsTeam, owners])
  const view = shown?.of === key ? shown.view : null
  if (!view) {
    return null
  }
  const { orgId, ownerId } = view
  const onSwitch = (on: boolean): void => {
    answers.changed()
    setSaving(true)
    void callBotTeamEveryone({ id, hostId }, { on, team: { orgId, ownerId } })
      .then((next) => {
        answers.changed()
        setShown((now) => (now?.of === key ? { of: key, view: next } : now))
      })
      .catch((error) => toast.error(botErrorMessage(error)))
      .finally(() => setSaving(false))
  }
  return { ...view, saving, onSwitch }
}
