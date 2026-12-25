// The owner's choice when creating a bot: start it with copies of another bot's soul and memory.
// Nothing is shared until a bot is picked, so a new bot starts blank as it always has.
import { useId, useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_CREATE_SHARE_FROM_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'

export type NewBotShareChoice = NonNullable<BotCreateParams['shareFrom']>

/** The pick as it is kept: the computer it was made on, and the choice. */
export type NewBotSharePick = { hostId: ExecutionHostId; choice: NewBotShareChoice | null }

const NONE = '__none__'

function NewBotSharePicker({
  bots,
  choice,
  onChange,
  disabled
}: {
  bots: readonly Bot[]
  choice: NewBotShareChoice | null
  onChange: (choice: NewBotShareChoice | null) => void
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const picked = choice && bots.some((bot) => bot.id === choice.botId) ? choice : null
  // Picked, and the bot is gone from the computer since: kept as an error until the owner picks again.
  const gone = choice !== null && picked === null
  const part = (key: 'soul' | 'memory', label: string) => (
    <label className="flex items-center gap-1.5 text-xs text-foreground">
      <Checkbox
        size="sm"
        checked={picked?.[key] ?? false}
        disabled={disabled}
        onCheckedChange={(on) => picked && onChange({ ...picked, [key]: on === true })}
      />
      {label}
    </label>
  )
  return (
    <div className="space-y-1.5">
      <p id={labelId} className="text-xs text-muted-foreground">
        {t('bots.new.shareFrom', 'Start from another bot')}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <Select
          value={choice?.botId ?? NONE}
          disabled={disabled}
          onValueChange={(botId) =>
            onChange(botId === NONE ? null : { botId, soul: true, memory: true })
          }
        >
          <SelectTrigger size="xs" aria-labelledby={labelId} className="max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t('bots.new.shareNone', 'Starts blank')}</SelectItem>
            {gone ? (
              <SelectItem value={choice.botId} disabled>
                {t('bots.new.shareGone', 'No longer there')}
              </SelectItem>
            ) : null}
            {bots.map((bot) => (
              <SelectItem key={bot.id} value={bot.id}>
                {bot.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {picked ? (
          <>
            {part('soul', t('settings.bots.soul', 'Soul'))}
            {part('memory', t('settings.bots.memory', 'Memory'))}
          </>
        ) : null}
      </div>
      {gone ? (
        <p className="text-xs text-destructive">
          {t('bots.new.shareGoneHint', 'That bot is gone: pick another, or start blank.')}
        </p>
      ) : null}
    </div>
  )
}

/** The owner's choice for a new bot made on `hostId`, among that computer's bots: `shareFrom` for
 *  the create call and `picker`, the control to render (null where the computer has no bots and
 *  nothing is picked, or an Orca too old to share). `initial` is what the choice starts at, and
 *  what `reset` puts back when the dialog closes; `dirty` says the owner changed it. The choice
 *  belongs to the computer it was made on, so switching computers starts over. `sourceHostId` is
 *  a second computer that must take the choice too: the offer's source, which reserves the create
 *  and may be older. `value` and `onValue` hand the pick to a caller that keeps it, for a view
 *  that is released and comes back; without them the hook keeps it. */
export function useNewBotShare({
  hostId,
  bots,
  initial,
  sourceHostId,
  disabled,
  value,
  onValue
}: {
  hostId: ExecutionHostId
  bots: readonly Bot[]
  initial?: NewBotShareChoice | null
  sourceHostId?: ExecutionHostId
  disabled?: boolean
  value?: NewBotSharePick
  onValue?: (pick: NewBotSharePick) => void
}): {
  choice: NewBotShareChoice | null
  shareFrom: BotCreateParams['shareFrom']
  dirty: boolean
  reset: () => void
  picker: React.ReactNode
} {
  const [own, setOwn] = useState<NewBotSharePick>({ hostId, choice: initial ?? null })
  const picked = value ?? own
  const setPicked = onValue ?? setOwn
  const hostSupports = useBotHostHas(hostId, BOTS_CREATE_SHARE_FROM_RUNTIME_CAPABILITY)
  const sourceSupports = useBotHostHas(
    sourceHostId ?? hostId,
    BOTS_CREATE_SHARE_FROM_RUNTIME_CAPABILITY
  )
  const supported = hostSupports && sourceSupports
  // Another computer: its bots are the only ones to share from, so the pick starts over.
  if (picked.hostId !== hostId) {
    setPicked({ hostId, choice: null })
  }
  // Never the choice made for another computer, not even for the render before it is cleared.
  const choice = picked.hostId === hostId ? picked.choice : null
  return {
    choice,
    // A bot that is gone since it was picked stays the owner's choice: the host refuses it, rather
    // than making a bot without what was asked for.
    shareFrom: supported && choice && (choice.soul || choice.memory) ? choice : undefined,
    dirty: JSON.stringify(choice ?? null) !== JSON.stringify(initial ?? null),
    reset: () => setPicked({ hostId, choice: initial ?? null }),
    // Kept while something is picked, so a bot that was the last one can still be cleared.
    picker:
      supported && (bots.length > 0 || choice !== null) ? (
        <NewBotSharePicker
          bots={bots}
          choice={choice}
          onChange={(next) => setPicked({ hostId, choice: next })}
          disabled={disabled}
        />
      ) : null
  }
}
