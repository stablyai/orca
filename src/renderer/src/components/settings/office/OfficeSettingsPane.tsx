import { ArrowRight, Building2 } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'

/** The Office switch, how an office works, and a way into one. */
export function OfficeSettingsPane({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const offices = useAppStore((s) => s.offices)
  const shown = settings.showOfficeSection !== false

  const openOffices = (): void => {
    const state = useAppStore.getState()
    const first = state.offices[0]
    if (first) {
      state.openOffice(first.id)
    } else {
      state.setOfficeDialog({ officeId: null })
    }
  }

  const steps = [
    [
      t('office.settings.stepCreateTitle', 'Pick the agents and where they run'),
      t(
        'office.settings.stepCreateDescription',
        'Choose the agents, the Orca Bot’s part, and a project, workspace and task group — existing or new.'
      )
    ],
    [
      t('office.settings.stepSendTitle', 'Send work from the office chat'),
      t(
        'office.settings.stepSendDescription',
        'Each agent that is on starts its own session, or the Orca Bot plans and hands out the parts.'
      )
    ],
    [
      t('office.settings.stepReviewTitle', 'Follow it in one place'),
      t(
        'office.settings.stepReviewDescription',
        'Status and replies show in the chat; the sessions also sit in their task group in the sidebar.'
      )
    ]
  ]

  return (
    <div className="space-y-8">
      <SettingsGroup>
        <SettingsSwitchRow
          label={t('office.settings.showSection', 'Show Office section')}
          description={t(
            'office.settings.showSectionDescription',
            'Show your offices in the sidebar and in Cmd+J. Hiding them keeps every office and its chat.'
          )}
          checked={shown}
          onChange={() => void updateSettings({ showOfficeSection: !shown })}
        />
      </SettingsGroup>
      <SettingsGroup
        title={t('office.settings.howItWorksTitle', 'How Office works')}
        bodyClassName="py-4"
      >
        <div className="space-y-4">
          <ol className="space-y-3">
            {steps.map(([title, description], index) => (
              <li key={title} className="flex items-start gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border/60 bg-muted/30 text-[11px] font-semibold text-muted-foreground">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm font-medium">{title}</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
                </div>
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="flex h-auto w-full items-center justify-start gap-3 whitespace-normal rounded-md border border-border/60 bg-muted/20 px-4 py-3 text-left transition-colors hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={openOffices}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
              <Building2 className="size-4" />
            </span>
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="block text-sm font-medium text-foreground">
                {offices.length > 0
                  ? t('office.settings.open', 'Open your offices')
                  : t('office.section.new', 'New office')}
              </span>
              <span className="block text-xs font-normal text-muted-foreground">
                {offices.length > 0
                  ? t('office.settings.openDescription', '{{count}} offices on this computer.', {
                      count: offices.length,
                      defaultValue_one: '{{count}} office on this computer.'
                    })
                  : t('office.settings.newDescription', 'Set up your first office.')}
              </span>
            </span>
            <ArrowRight className="ml-auto size-4 shrink-0 text-muted-foreground" />
          </button>
        </div>
      </SettingsGroup>
    </div>
  )
}
