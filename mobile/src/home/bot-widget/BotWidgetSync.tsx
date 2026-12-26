import { useEffect } from 'react'
import { useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { BotWidgetSource } from './bot-widget-snapshot'
import { syncBotWidget } from './bot-widget-store'

/** Keeps the iOS bot widget in step with a shown Home; a hidden Home's reads are frozen. */
export function BotWidgetSync({
  bots,
  worktreeInfo,
  active
}: BotWidgetSource & { active: boolean }): null {
  const locale = useMobileUiLocale()
  useEffect(() => {
    if (active) {
      syncBotWidget({ bots, worktreeInfo }, locale)
    }
  }, [active, bots, worktreeInfo, locale])
  return null
}
