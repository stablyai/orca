import { useTranslate } from '@/i18n/use-translate'
import { zcodePlanSiteLabel, type ZcodeDisplayPlan } from './zcode-plan-usage-windows'
export function ZcodePlanSummaryText({
  accessNotice,
  detailsUnavailable,
  displayPlans,
  hostLabel,
  hostNamed,
  cliConfigured
}: {
  accessNotice: React.ReactNode
  detailsUnavailable: boolean
  displayPlans: readonly ZcodeDisplayPlan[]
  hostLabel: string | null
  hostNamed?: boolean
  cliConfigured?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {' '}
      {accessNotice ? (
        <p className="text-xs font-medium">{accessNotice}</p>
      ) : detailsUnavailable && displayPlans.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.ZcodePlanAccountsSection.detailsUnavailable',
            'Plan credential details are only readable on the computer running Orca.'
          )}
        </p>
      ) : displayPlans.length > 0 ? (
        <>
          <p className="text-xs font-medium">
            {displayPlans.length === 1 && displayPlans[0]?.site
              ? t(
                  'auto.components.settings.ZcodePlanAccountsSection.keyStored',
                  'API key saved · {{value0}}',
                  { value0: zcodePlanSiteLabel(displayPlans[0].site, t) }
                )
              : t(
                  'auto.components.settings.ZcodePlanAccountsSection.plansStoredCount',
                  '{{count}} GLM Coding Plans saved',
                  {
                    count: displayPlans.length,
                    defaultValue_one: '{{count}} GLM Coding Plan saved'
                  }
                )}
          </p>
          <p className="text-xs text-muted-foreground">
            {hostLabel === null
              ? t(
                  'auto.components.settings.ZcodePlanAccountsSection.keyStoredHelp',
                  'Stored locally and sent only to the selected site for usage refreshes. It takes priority over the ZCode CLI sign-in.'
                )
              : !hostNamed
                ? t(
                    'auto.components.settings.ZcodePlanAccountsSection.keyStoredOnHostHelpNoName',
                    'Stored on the remote server and sent from there only to the selected site for usage refreshes. It takes priority over the ZCode CLI sign-in.'
                  )
                : t(
                    'auto.components.settings.ZcodePlanAccountsSection.keyStoredOnHostHelp',
                    'Stored on {{host}} and sent from there only to the selected site for usage refreshes. It takes priority over the ZCode CLI sign-in.',
                    { host: hostLabel }
                  )}
          </p>
        </>
      ) : cliConfigured ? (
        <>
          <p className="text-xs font-medium">
            {t(
              'auto.components.settings.ZcodePlanAccountsSection.usingCli',
              'Using the ZCode CLI sign-in'
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {hostLabel === null
              ? t(
                  'auto.components.settings.ZcodePlanAccountsSection.usingCliHelp',
                  'Orca reads the selected Coding Plan from the ZCode CLI credential store on this computer. Save an API key below to link the plan here instead.'
                )
              : !hostNamed
                ? t(
                    'auto.components.settings.ZcodePlanAccountsSection.usingCliOnHostHelpNoName',
                    'Orca reads the selected Coding Plan from the ZCode CLI credential store on the remote server. Save an API key below to link the plan there instead.'
                  )
                : t(
                    'auto.components.settings.ZcodePlanAccountsSection.usingCliOnHostHelp',
                    'Orca reads the selected Coding Plan from the ZCode CLI credential store on {{host}}. Save an API key below to link the plan there instead.',
                    { host: hostLabel }
                  )}
          </p>
        </>
      ) : (
        <>
          <p className="text-xs font-medium">
            {t(
              'auto.components.settings.ZcodePlanAccountsSection.notConfigured',
              'No GLM Coding Plan linked'
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {hostLabel === null
              ? t(
                  'auto.components.settings.ZcodePlanAccountsSection.notConfiguredHelp',
                  'Save the plan API key below, or sign in with the ZCode CLI on this computer.'
                )
              : !hostNamed
                ? t(
                    'auto.components.settings.ZcodePlanAccountsSection.notConfiguredOnHostHelpNoName',
                    'Save the plan API key below, or sign in with the ZCode CLI on the remote server.'
                  )
                : t(
                    'auto.components.settings.ZcodePlanAccountsSection.notConfiguredOnHostHelp',
                    'Save the plan API key below, or sign in with the ZCode CLI on {{host}}.',
                    { host: hostLabel }
                  )}
          </p>
        </>
      )}
    </>
  )
}
