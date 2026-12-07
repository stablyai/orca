import type { ReactNode } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '@/components/ui/badge'
import type { useAutomaticAccountSwitching } from '@/components/provider-accounts/use-automatic-account-switching'
import { useSwitchableAccountEvidence } from '@/components/provider-accounts/use-switchable-account-evidence'
import { useAppStore } from '@/store/index'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { StatusBarUsageChangeNoticeCard } from './StatusBarUsageChangeNoticeCard'
import { useUsagePercentageDisplayChangeNotice } from './UsagePercentageDisplayChangeNotice'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

export function StatusBarUsageChangeNotices({
  children,
  hasVisibleUsageMeters,
  ownerUsage,
  automaticSwitch
}: {
  children: ReactNode
  hasVisibleUsageMeters: boolean
  ownerUsage: OwnerUsageRateLimits
  automaticSwitch: Pick<
    NonNullable<ReturnType<typeof useAutomaticAccountSwitching>>,
    'enabled' | 'save'
  > | null
}): React.JSX.Element {
  const t = useTranslate()
  const ready = useAppStore((s) => s.persistedUIReady)
  const dismissed = useAppStore((s) => s.statusBarCompactChangeNoticeDismissed)
  const dismiss = useAppStore((s) => s.dismissStatusBarCompactChangeNotice)
  const percentageDismissed = useAppStore((s) => s.usagePercentageDisplayChangeNoticeDismissed)
  const autoSwitchDismissed = useAppStore((s) => s.automaticAccountSwitchNoticeDismissed)
  const dismissAutoSwitch = useAppStore((s) => s.dismissAutomaticAccountSwitchNotice)
  const mode = useAppStore((s) => s.statusBarUsageMode)
  const visible = useAppStore((s) => s.statusBarVisible)
  const modal = useAppStore((s) => s.activeModal)

  const percentageNotice = useUsagePercentageDisplayChangeNotice(hasVisibleUsageMeters)
  const compactPending = !dismissed && mode === 'compact'
  const autoSwitchCandidate =
    !compactPending &&
    percentageDismissed &&
    ready &&
    visible &&
    hasVisibleUsageMeters &&
    modal === 'none' &&
    !autoSwitchDismissed &&
    !ownerUsage.remoteUnreachable &&
    automaticSwitch !== null &&
    !automaticSwitch.enabled
  const target: RuntimeClientTarget = ownerUsage.remoteOwner?.environmentId
    ? { kind: 'environment', environmentId: ownerUsage.remoteOwner.environmentId }
    : LOCAL_TARGET
  const hasSwitchableAccounts = useSwitchableAccountEvidence({
    enabled: autoSwitchCandidate,
    target,
    ownerAccounts: ownerUsage.accounts,
    rateLimits: ownerUsage.rateLimits
  })

  const notice = compactPending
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
    : !percentageDismissed
      ? percentageNotice
      : {
          noticeKey: 'autoSwitch',
          eligible: autoSwitchCandidate && hasSwitchableAccounts,
          dismiss: dismissAutoSwitch,
          icon: <ArrowLeftRight className="size-3.5" />,
          title: t(
            'auto.components.status.bar.StatusBarUsageChangeNotices.autoSwitchTitle',
            'Automatic account switching'
          ),
          description: t(
            'auto.components.status.bar.StatusBarUsageChangeNotices.autoSwitchBody',
            'When an agent hits its usage limit in a chat or terminal, Orca switches to your next saved account so you can continue.'
          ),
          action: {
            label: t(
              'auto.components.status.bar.StatusBarUsageChangeNotices.autoSwitchAction',
              'Turn on'
            ),
            onClick: () => {
              dismissAutoSwitch()
              void automaticSwitch?.save(true)
            }
          }
        }

  // Keep the usage trigger and open menu mounted when the notice changes.
  return <StatusBarUsageChangeNoticeCard {...notice}>{children}</StatusBarUsageChangeNoticeCard>
}
