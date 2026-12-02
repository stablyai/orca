import { useCallback } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { OfficeBotMode } from '../../../../shared/offices/office-record'

export function useOfficeBotModeLabel(): (mode: OfficeBotMode) => string {
  const t = useTranslate()
  return useCallback(
    (mode: OfficeBotMode) =>
      mode === 'delegate'
        ? t('office.bot.delegate', 'Delegate')
        : mode === 'discuss'
          ? t('office.bot.discuss', 'Discuss')
          : t('office.bot.off', 'Off'),
    [t]
  )
}
