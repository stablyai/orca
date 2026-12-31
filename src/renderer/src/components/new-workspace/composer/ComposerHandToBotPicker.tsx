import React, { useMemo } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { sortBotsBySidebarOrder } from '#shared/bots/workspaces/bot-homes'
import type { HandToBotPick } from '@/lib/workspace/creation/hand-over-created-worktree'

type ComposerHandToBotPickerProps = {
  /** The picked bot, or null for the default create (no hand-over). */
  value: HandToBotPick | null
  onChange: (value: HandToBotPick | null) => void
  /** Where the worktree will run: local bots can take any workspace, server bots only their own. */
  targetHostId: ExecutionHostId | null | undefined
}

/** Optional bot picker in the Create worktree dialog: the new worktree is handed to the bot on create. */
export function ComposerHandToBotPicker({
  value,
  onChange,
  targetHostId
}: ComposerHandToBotPickerProps): React.JSX.Element | null {
  const t = useTranslate()
  const enabled = useBotsEnabled()
  const listed = useBots(enabled)
  const bots = useMemo(
    () =>
      sortBotsBySidebarOrder(
        listed.filter(
          (bot) =>
            bot.hostId === LOCAL_EXECUTION_HOST_ID ||
            (targetHostId != null && bot.hostId === targetHostId)
        )
      ),
    [listed, targetHostId]
  )
  if (!enabled || bots.length === 0) {
    return null
  }
  const key = value ? botRefKey({ id: value.botId, hostId: value.hostId }) : ''
  const id = 'composer-hand-to-bot'
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {t('components.newWorkspace.handToBotOptional', 'Hand to bot [Optional]')}
      </label>
      <select
        id={id}
        value={bots.some((bot) => botRefKey(bot) === key) ? key : ''}
        onChange={(event) => {
          const bot = bots.find((entry) => botRefKey(entry) === event.target.value)
          onChange(bot ? { botId: bot.id, hostId: bot.hostId } : null)
        }}
        className="h-9 w-full min-w-0 appearance-none rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 dark:bg-input/30"
      >
        <option value="">
          {t('components.newWorkspace.handToBotNone', 'None — create it under Projects')}
        </option>
        {bots.map((bot) => (
          <option key={botRefKey(bot)} value={botRefKey(bot)}>
            {bot.name}
          </option>
        ))}
      </select>
    </div>
  )
}
