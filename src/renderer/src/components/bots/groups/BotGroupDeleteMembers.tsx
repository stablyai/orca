import { useId, useState } from 'react'
import type { Bot } from '#shared/bot-types'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { BotGroupMemberRow } from './BotGroupMemberRow'
import { BotPickRows } from './BotPickList'

export function BotGroupDeleteMembers({
  members,
  eligible,
  onChange
}: {
  members: readonly Bot[]
  eligible: readonly Bot[]
  onChange: (selection: readonly Bot[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [selected, setSelected] = useState<readonly Bot[]>([])
  function choose(next: readonly Bot[]): void {
    setSelected(next)
    onChange(next)
  }
  const all = selected.length === eligible.length
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          strongEdge
          checked={all || (selected.length ? 'indeterminate' : false)}
          onCheckedChange={(checked) => choose(checked === true ? eligible : [])}
        />
        <Label htmlFor={id} id={`${id}-label`}>
          {t('bots.groups.alsoDeleteBots', 'Also delete member bots')}
        </Label>
        <span className="ms-auto text-xs tabular-nums text-muted-foreground" aria-live="polite">
          {t('bots.groups.picked', '{{count}} picked', { count: selected.length })}
        </span>
      </div>
      <BotPickRows role="group" labelledBy={`${id}-label`} compact>
        {members.map((bot) => {
          const enabled = eligible.includes(bot)
          const checked = selected.includes(bot)
          return (
            <BotGroupMemberRow
              key={botRefKey(bot)}
              bot={bot}
              purpose={
                enabled
                  ? null
                  : bot.hostId !== eligible[0].hostId
                    ? t('bots.groups.keepGuestBot', 'Kept on another computer')
                    : t('bots.groups.keepOtherGroupBot', 'Kept in another group')
              }
              compact
              showHost={false}
              disabled={!enabled}
              on={checked}
              pop={false}
              onToggle={() =>
                choose(checked ? selected.filter((entry) => entry !== bot) : [...selected, bot])
              }
            />
          )
        })}
      </BotPickRows>
      <p className="text-xs text-muted-foreground">
        {t(
          'bots.groups.keepBotFolders',
          'Bot folders stay on disk, including their soul and memory.'
        )}
      </p>
    </div>
  )
}
