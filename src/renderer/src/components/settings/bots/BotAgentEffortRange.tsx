// The effort range for the workers and subagents a bot starts; its own chats keep the picker's effort.
import { useContext } from 'react'
import {
  SettingsControlsOffContext,
  SettingsInsetGroup
} from '@/components/bots/settings-view/BotSettingsRows'
import { useBotComputerLabel, useBotHostLabel } from '@/components/bots/hosts/use-bot-host-label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import { BOTS_AGENT_EFFORT_RANGE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_AGENT_EFFORT_LEVELS as LEVELS,
  effortIsInRange,
  type BotAgentEffortLevel
} from '../../../../../shared/bots/settings/bot-agent-effort-range'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'

const NO_LIMIT = 'no-limit'

const levelLabels = (t: Translate): Record<BotAgentEffortLevel, string> => ({
  low: t('components.native-chat.composer.optionValue.low', 'Low'),
  medium: t('components.native-chat.composer.optionValue.medium', 'Medium'),
  high: t('components.native-chat.composer.optionValue.high', 'High'),
  xhigh: t('components.native-chat.composer.optionValue.xhigh', 'Extra high'),
  max: t('components.native-chat.composer.optionValue.max', 'Max')
})

export function BotAgentEffortRange({
  bot,
  update
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}): React.JSX.Element {
  const t = useTranslate()
  const supported = useBotHostHas(bot.hostId, BOTS_AGENT_EFFORT_RANGE_RUNTIME_CAPABILITY)
  const pairedServer = useBotComputerLabel(bot.hostId)
  // The host label alone is null in a paired web window; it stays first as it follows late renames.
  const host = useBotHostLabel(bot.hostId) ?? pairedServer
  const controlsOff = useContext(SettingsControlsOffContext)
  const { lowest, highest } = bot.agentEffortRange ?? {}
  const save = (next: { lowest?: BotAgentEffortLevel; highest?: BotAgentEffortLevel }): void => {
    void update({ agentEffortRange: next.lowest || next.highest ? next : null })
  }
  return (
    <SettingsInsetGroup
      title={t('settings.bots.effortRange.title', 'Effort for workers and subagents')}
      foot={
        supported || !host
          ? t(
              'settings.bots.effortRange.description',
              '{{name}} picks an effort in this range for each agent it starts. Its own chats don’t change.',
              { name: bot.name }
            )
          : t(
              'settings.bots.effortRange.updateHost',
              'Update Orca on {{host}} to change this setting there.',
              { host }
            )
      }
    >
      <fieldset
        disabled={controlsOff}
        className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 py-2.5"
      >
        <EffortSelect
          label={t('settings.bots.effortRange.lowest', 'Lowest effort')}
          unset={t('settings.bots.effortRange.noMinimum', 'No minimum')}
          value={lowest}
          disabled={!supported}
          allows={(level) => effortIsInRange(level, { highest })}
          onChange={(level) => save({ lowest: level, highest })}
        />
        <span aria-hidden className="text-xs text-muted-foreground">
          –
        </span>
        <EffortSelect
          label={t('settings.bots.effortRange.highest', 'Highest effort')}
          unset={t('settings.bots.effortRange.noMaximum', 'No maximum')}
          value={highest}
          disabled={!supported}
          allows={(level) => effortIsInRange(level, { lowest })}
          onChange={(level) => save({ lowest, highest: level })}
        />
      </fieldset>
    </SettingsInsetGroup>
  )
}

function EffortSelect({
  label,
  unset,
  value,
  disabled,
  allows,
  onChange
}: {
  label: string
  /** What no limit on this end reads as. */
  unset: string
  value: BotAgentEffortLevel | undefined
  disabled: boolean
  /** Whether a level keeps the lowest at or below the highest. */
  allows: (level: BotAgentEffortLevel) => boolean
  onChange: (level: BotAgentEffortLevel | undefined) => void
}): React.JSX.Element {
  const labels = levelLabels(useTranslate())
  return (
    <Select
      value={value ?? NO_LIMIT}
      disabled={disabled}
      onValueChange={(next) => onChange(LEVELS.find((level) => level === next))}
    >
      <SelectTrigger size="xs" aria-label={label} className="min-w-0 flex-auto">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_LIMIT}>{unset}</SelectItem>
        {LEVELS.map((level) => (
          <SelectItem key={level} value={level} disabled={!allows(level)}>
            {labels[level]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
