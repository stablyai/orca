import { SettingsSegmentedControl } from '../../settings/form-controls/SettingsFormControls'
import type { AgentDashboardMode } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { useTranslate } from '@/i18n/use-translate'

/** A board's "Open as" choice: beside the sidebar, or in its own window. */
export function DashboardOpenModeControl({
  mode,
  onChange,
  ariaLabel
}: {
  mode: AgentDashboardMode
  onChange: (mode: AgentDashboardMode) => void
  ariaLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="flex items-start justify-between gap-3 rounded-md px-1.5 py-1.5">
        <span className="min-w-0 space-y-0.5">
          <span className="block text-[12px] font-medium leading-4 text-foreground">
            {t('auto.components.settings.ExperimentalPane.agentDashboard.modeLabel', 'Open as')}
          </span>
          <span className="block text-[11px] leading-4 text-muted-foreground">
            {t(
              'auto.components.settings.ExperimentalPane.agentDashboard.modeCopy',
              'Show the dashboard as an in-window board beside the sidebar or a separate pop-out window.'
            )}
          </span>
        </span>
      </div>
      <div className="px-1.5 pb-1">
        <SettingsSegmentedControl
          value={mode}
          onChange={onChange}
          ariaLabel={ariaLabel}
          size="sm"
          equalWidth
          options={[
            {
              value: 'in-window',
              label: t(
                'auto.components.settings.ExperimentalPane.agentDashboard.modeInWindow',
                'In-window'
              )
            },
            {
              value: 'popout',
              label: t(
                'auto.components.settings.ExperimentalPane.agentDashboard.modePopout',
                'Pop-out'
              )
            }
          ]}
        />
      </div>
    </>
  )
}
