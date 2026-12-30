import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentPickerChoice } from './agent-picker-search-rows'
import type { AgentModelPickerRow } from './AgentModelPickerSection'

/** The card's heading, since its row can be scrolled away or give way to a row that sets nothing. */
export function AgentModelPickerCard({
  row,
  titled,
  children
}: {
  row: Pick<AgentModelPickerRow, 'icon' | 'label'>
  /** Off under the list, where the picked row right above already names it. */
  titled: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <>
      {titled ? (
        <div className="flex h-9 items-center gap-2 border-b border-border px-3 text-[13px] font-medium">
          {row.icon}
          <span className="min-w-0 truncate" title={row.label}>
            {row.label}
          </span>
        </div>
      ) : null}
      {children}
    </>
  )
}

/** A bot brings its own model, so there is nothing here to set. */
export function AgentModelPickerBotSetup({
  runsOn,
  usesChatDefault
}: NonNullable<AgentPickerChoice['bot']>): React.JSX.Element {
  const t = useTranslate()
  return (
    <div data-agent-model-setup="" className="flex flex-col gap-1 px-3 py-2.5 text-xs">
      {runsOn ? (
        <div className="flex items-baseline justify-between gap-3">
          <span className="shrink-0">{t('agentPicker.runsOn', 'Runs on')}</span>
          <span className="truncate text-muted-foreground" title={runsOn}>
            {runsOn}
          </span>
        </div>
      ) : null}
      <p className="leading-4 text-muted-foreground">
        {usesChatDefault
          ? t(
              'bots.new.usingChatDefault',
              'Using your chat default. Background runs use your Agents setting.'
            )
          : t('agentPicker.botOwnSettings', 'Model and reasoning are set in each bot’s settings.')}
      </p>
    </div>
  )
}
