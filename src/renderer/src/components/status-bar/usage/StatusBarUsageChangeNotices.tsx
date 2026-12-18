import type { ReactNode } from 'react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '@/components/ui/badge'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { StatusBarUsageChangeNoticeCard } from './StatusBarUsageChangeNoticeCard'
import { useUsagePercentageDisplayChangeNotice } from './UsagePercentageDisplayChangeNotice'
import { appStoreActions } from '@/store/actions'

export function StatusBarUsageChangeNotices({
  children,
  hasVisibleUsageMeters
}: {
  children: ReactNode
  hasVisibleUsageMeters: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const ready = useAppStoreKey('persistedUIReady')
  const dismissed = useAppStoreKey('statusBarCompactChangeNoticeDismissed')
  const dismiss = appStoreActions.dismissStatusBarCompactChangeNotice
  const mode = useAppStoreKey('statusBarUsageMode')
  const visible = useAppStoreKey('statusBarVisible')
  const modal = useAppStoreKey('activeModal')

  const percentageNotice = useUsagePercentageDisplayChangeNotice(hasVisibleUsageMeters)
  const notice =
    !dismissed && mode === 'compact'
      ? {
          noticeKey: 'compact',
          eligible: ready && visible && hasVisibleUsageMeters && modal === 'none',
          dismiss,
          title: t(
            'auto.components.status.bar.StatusBarUsageChangeNotices.compactTitle',
            'Usage display is now compact'
          ),
          description: (
            <Trans
              i18n={i18n}
              defaults={t(
                'auto.components.status.bar.StatusBarUsageChangeNotices.compactBody',
                'One headline metric per provider. Choose <detailed>Detailed</detailed> in the Usage menu to show more limits.'
              )}
              components={{ detailed: <Badge variant="dot" /> }}
            />
          )
        }
      : percentageNotice

  // Keep the usage trigger and open menu mounted when the notice changes.
  return <StatusBarUsageChangeNoticeCard {...notice}>{children}</StatusBarUsageChangeNoticeCard>
}
