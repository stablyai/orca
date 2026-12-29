// "Everyone on the team" for one bot: what its host last knew at once, then as the team reads now.
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Bot } from '#shared/bot-types'
import type { BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import { botErrorMessage } from '../core/bot-presentation'
import { callBotTeamEveryone } from './bot-team-share-rpc'

export type BotTeamEveryoneRow = BotTeamEveryoneView & {
  saving: boolean
  onSwitch: (on: boolean) => void
}

/** undefined until the host first answers; null where there is no such row. */
export function useBotTeamEveryone(bot: Bot): BotTeamEveryoneRow | null | undefined {
  const [view, setView] = useState<BotTeamEveryoneView | null | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  // Only the newest call's answer is shown.
  const latest = useRef(0)
  const { id, hostId } = bot
  // Who has the bot changed: which of them the team brings may have too.
  const people = (bot.shares ?? []).map((share) => share.shareId).join()
  useEffect(() => {
    const call = ++latest.current
    let open = true
    const show = (next: BotTeamEveryoneView | null): void => {
      if (open && latest.current === call) {
        setView(next)
      }
    }
    callBotTeamEveryone({ id, hostId }, {}).then(show, () => show(null))
    return () => {
      open = false
    }
  }, [id, hostId, people])
  useEffect(() => {
    let open = true
    callBotTeamEveryone({ id, hostId }, { refresh: true }).then(
      (next) => {
        if (open) {
          latest.current++
          setView(next)
        }
      },
      () => {}
    )
    return () => {
      open = false
    }
  }, [id, hostId])
  if (!view) {
    return view
  }
  return {
    ...view,
    saving,
    onSwitch: (on) => {
      const call = ++latest.current
      setSaving(true)
      callBotTeamEveryone({ id, hostId }, { on })
        .then(
          (next) => {
            if (latest.current === call) {
              setView(next)
            }
          },
          (error: unknown) => toast.error(botErrorMessage(error))
        )
        .finally(() => setSaving(false))
    }
  }
}
