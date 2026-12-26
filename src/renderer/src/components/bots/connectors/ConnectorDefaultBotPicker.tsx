import React from 'react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'

const ASK_EACH_TIME = 'ask'

/** Shared default-bot selector for Linear, GitHub, and Discord account settings. */
export function ConnectorDefaultBotPicker(p: {
  bots: readonly Pick<Bot, 'id' | 'name'>[]
  defaultBotId: string | null
  ariaLabel: string
  askEachTimeLabel?: string
  otherComputerLabel?: string
  onChoose: (botId: string | null) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const elsewhere =
    p.defaultBotId && !p.bots.some((b) => b.id === p.defaultBotId) ? p.defaultBotId : null
  const askLabel = p.askEachTimeLabel ?? t('bots.linear.account.askEachTime', 'Ask which bot')
  const otherLabel =
    p.otherComputerLabel ?? t('bots.linear.account.otherComputer', 'A bot on another computer')
  return (
    <Select
      value={p.defaultBotId ?? ASK_EACH_TIME}
      onValueChange={(v) => void p.onChoose(v === ASK_EACH_TIME ? null : v)}
    >
      <SelectTrigger
        size="sm"
        aria-label={p.ariaLabel}
        className="min-w-[min(10rem,100%)] max-w-full"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ASK_EACH_TIME}>{askLabel}</SelectItem>
        {p.bots.map((b) => (
          <SelectItem key={b.id} value={b.id}>
            {b.name}
          </SelectItem>
        ))}
        {elsewhere && <SelectItem value={elsewhere}>{otherLabel}</SelectItem>}
      </SelectContent>
    </Select>
  )
}
