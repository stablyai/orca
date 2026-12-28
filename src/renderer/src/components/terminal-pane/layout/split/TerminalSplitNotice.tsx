import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { toast } from 'sonner'
import { getSettingsTitleTargetId } from '@/components/settings/section-layout/settings-target-highlight'
import { getTerminalEqualizeSplitsEntry } from '@/components/settings/terminal/appearance/terminal-pane-appearance-search'
import { FeatureEnabledNotice } from '@/components/shared/FeatureEnabledNotice'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'

let markingNoticeSeen = false

export function notifyEqualizedTerminalSplit(): void {
  const { settings } = useAppStore.getState()
  if (
    markingNoticeSeen ||
    !settings?.terminalEqualizeSplitsNoticePending ||
    settings.terminalEqualizeSplits === false
  ) {
    return
  }
  markingNoticeSeen = true
  void appStoreActions
    .updateSettings({ terminalEqualizeSplitsNoticePending: false })
    .finally(() => {
      markingNoticeSeen = false
    })
  toast.custom((id) => <TerminalSplitNotice onDismiss={() => toast.dismiss(id)} />, {
    id: 'terminal-equalize-splits',
    duration: Infinity,
    closeButton: false,
    unstyled: true
  })
}

function TerminalSplitNotice({ onDismiss }: { onDismiss: () => void }): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)

  async function turnOff(): Promise<void> {
    setSaving(true)
    try {
      await appStoreActions.updateSettingsOrThrow({ terminalEqualizeSplits: false })
      onDismiss()
    } catch {
      setSaving(false)
      toast.error(
        t(
          'components.settings.TerminalInteraction.equalizeSplitsFailed',
          'Could not turn off equal terminal splits.'
        )
      )
    }
  }

  return (
    <FeatureEnabledNotice
      saving={saving}
      title={t(
        'components.settings.TerminalInteraction.equalizeSplitsNotice',
        'Terminal panes now split evenly'
      )}
      description={t(
        'components.settings.TerminalInteraction.equalizeSplitsNoticeBody',
        'Orca rebalances the whole row or column when you split or close a pane.'
      )}
      settings={{
        label: t('components.settings.TerminalInteraction.settingsLink', 'Settings › Terminal'),
        onClick: () => {
          onDismiss()
          appStoreActions.openSettingsTarget({
            pane: 'terminal',
            repoId: null,
            sectionId: getSettingsTitleTargetId(getTerminalEqualizeSplitsEntry().title)
          })
          appStoreActions.openSettingsPage()
        }
      }}
      turnOff={{
        label: t('components.settings.TerminalInteraction.turnOff', 'Turn off'),
        onClick: () => void turnOff()
      }}
      gotIt={{ label: t('featureTips.gotIt', 'Got it'), onClick: onDismiss }}
    >
      <SplitDiagram />
    </FeatureEnabledNotice>
  )
}

const paneGroup =
  'grid h-9 min-w-0 flex-1 divide-x divide-(--notice-border) rounded-md border border-(--notice-border)'
const PERCENT_FORMAT: Intl.NumberFormatOptions = { style: 'percent', maximumFractionDigits: 1 }

function SplitDiagram(): React.JSX.Element {
  const t = useTranslate()
  const percent = uiNumberFormat(PERCENT_FORMAT, useIntlLocale())
  const pane = (share: number, fraction: string): React.JSX.Element => (
    <span className="grid place-items-center">
      <span className="text-sm @min-[20rem]:hidden">{fraction}</span>
      <span className="hidden @min-[20rem]:inline">{percent.format(share)}</span>
    </span>
  )
  return (
    <div
      role="img"
      aria-label={t(
        'components.settings.TerminalInteraction.equalizeSplitsDiagram',
        'One pane used to take half the space and two took a quarter each. Now each pane gets a third.'
      )}
      className="@container mt-3 flex items-center gap-3 text-xs tabular-nums"
    >
      <div
        className={cn(
          paneGroup,
          'grid-cols-[2fr_1fr_1fr] bg-secondary text-(--notice-description)'
        )}
      >
        {pane(1 / 2, '½')}
        {pane(1 / 4, '¼')}
        {pane(1 / 4, '¼')}
      </div>
      <ArrowRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
      <div className={cn(paneGroup, 'grid-cols-3 bg-accent font-medium')}>
        {pane(1 / 3, '⅓')}
        {pane(1 / 3, '⅓')}
        {pane(1 / 3, '⅓')}
      </div>
    </div>
  )
}
