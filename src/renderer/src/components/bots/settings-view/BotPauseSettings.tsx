import { useToggleBotPaused } from '../use-toggle-bot-paused'
import { BOTS_QUOTA_PAUSE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { useBotHostHas } from '@/lib/bot-host-status'
import { createBotHostRead, useBotHostRead } from '../use-bot-host-read'
import { useBotHostReadState } from '../use-bot-host-read-state'
import { Button } from '@/components/ui/button'
import { useContext, useEffect, useId, useRef, useState } from 'react'
import { Activity, BatteryLow } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BotQuotaPausePercentSchema,
  DEFAULT_BOT_QUOTA_PAUSE_PERCENT
} from '../../../../../shared/bots/bot-quota-pause-settings'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { BotSettingsSwitch, SettingsControlsOffContext, SettingsInsetRow } from './BotSettingsRows'

const quotaAvailability = createBotHostRead(
  'bots.quotaAvailability',
  (reply: { readable: boolean }) => reply.readable,
  'Could not check bot quota',
  ['bot', 'settings']
)

function BotQuotaPauseRow({
  bot,
  update,
  inputRef
}: {
  bot: Bot
  inputRef: React.Ref<HTMLInputElement>
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const read = useBotHostRead(quotaAvailability, bot)
  const { refreshFailed } = useBotHostReadState(quotaAvailability, bot)
  const offline = useContext(SettingsControlsOffContext)
  const readable = read && !refreshFailed && !offline
  const enabled = bot.quotaPauseEnabled !== false
  const percent = bot.quotaPausePercent ?? DEFAULT_BOT_QUOTA_PAUSE_PERCENT
  const [draft, setDraft] = useState<string | null>(null)
  const errorId = useId()
  const invalid = draft !== null && !BotQuotaPausePercentSchema.safeParse(Number(draft)).success
  const title = t('bots.settingsView.quotaPause.title', 'Pause on low quota')
  function save(): void {
    if (draft === null || invalid) {
      return
    }
    if (Number(draft) !== percent) {
      void update({ quotaPausePercent: Number(draft) })
    }
    setDraft(null)
  }
  return (
    <SettingsInsetRow
      icon={<BatteryLow />}
      title={title}
      detail={
        invalid ? (
          <span id={errorId}>
            {t('bots.settingsView.quotaPause.invalid', 'Enter a whole number from 1 to 100.')}
          </span>
        ) : !readable ? (
          t(
            'bots.settingsView.quotaPause.unavailable',
            'The host couldn’t verify this bot’s quota. Auto-pause is inactive.'
          )
        ) : (
          t(
            'bots.settingsView.quotaPause.detail',
            'Uses the remaining quota Orca can read for this agent.'
          )
        )
      }
      wrapDetail
      wrapEnd
      end={
        <>
          <span className="inline-flex items-center gap-1 pr-1.5">
            <Input
              ref={inputRef}
              aria-label={t(
                'bots.settingsView.quotaPause.percent',
                'Remaining quota threshold (%)'
              )}
              aria-invalid={invalid}
              aria-describedby={invalid ? errorId : undefined}
              type="number"
              density="compact"
              className="w-16"
              min={1}
              max={100}
              step={1}
              value={draft ?? percent}
              onChange={(event) => setDraft(event.currentTarget.value)}
              onBlur={save}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !invalid) {
                  event.currentTarget.blur()
                }
              }}
            />
            <span aria-hidden className="text-xs text-muted-foreground">
              %
            </span>
          </span>
          {enabled && !readable ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void update({ quotaPauseEnabled: false })}
            >
              {t('bots.settingsView.quotaPause.turnOff', 'Turn off')}
            </Button>
          ) : (
            <BotSettingsSwitch
              checked={enabled}
              aria-label={title}
              onCheckedChange={(checked) => {
                setDraft(null)
                void update({ quotaPauseEnabled: checked })
              }}
            />
          )}
        </>
      }
    />
  )
}

export function BotPauseSettings({
  bot,
  update,
  focusQuota
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
  focusQuota?: boolean
}) {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const supportsQuota = useBotHostHas(bot.hostId, BOTS_QUOTA_PAUSE_RUNTIME_CAPABILITY)
  const focus = () => requestAnimationFrame(() => input.current?.focus())
  const togglePaused = useToggleBotPaused(bot, update, focus)
  useEffect(() => {
    if (!focusQuota || !supportsQuota) {
      return
    }
    const frame = focus()
    return () => cancelAnimationFrame(frame)
  }, [focusQuota, supportsQuota])
  return (
    <>
      <SettingsInsetRow
        icon={<Activity />}
        title={t('settings.bots.active', 'Active')}
        end={
          <BotSettingsSwitch
            checked={!bot.paused}
            aria-label={t('settings.bots.active', 'Active')}
            onCheckedChange={() => void togglePaused()}
          />
        }
      />
      {supportsQuota ? <BotQuotaPauseRow bot={bot} update={update} inputRef={input} /> : null}
    </>
  )
}
