import { useTranslate } from '@/i18n/use-translate'
import type { ZcodePlanSite } from '../../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { zcodePlanSiteLabel } from './zcode-plan-site-label'

/** Which credential the host reads GLM Coding Plan usage with. */
export function ZcodePlanCredentialStatus({
  hostLabel,
  hostNamed,
  apiKeyConfigured,
  cliConfigured,
  site,
  usageOnly
}: {
  /** Null for this computer. */
  hostLabel: string | null
  /** False when hostLabel is the generic remote fallback, which cannot fill a {{host}} slot. */
  hostNamed: boolean
  apiKeyConfigured: boolean
  cliConfigured: boolean
  site: ZcodePlanSite | undefined
  usageOnly: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (apiKeyConfigured) {
    return (
      <>
        <p className="text-xs font-medium">
          {t(
            'auto.components.settings.ZcodePlanAccountsSection.keyStored',
            'API key saved · {{value0}}',
            { value0: zcodePlanSiteLabel(site ?? 'zai', t) }
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {usageOnly
            ? hostLabel === null
              ? t(
                  'auto.components.settings.ZcodePlanAccountsSection.keyStoredUsageOnlyHelp',
                  'Stored locally and sent only to the selected site for usage refreshes. Not used for ZCode chats (standalone ZCode CLI keeps its own sign-in; ZCode Desktop’s bundled runtime uses its own stored credential).'
                )
              : !hostNamed
                ? t(
                    'auto.components.settings.ZcodePlanAccountsSection.keyStoredUsageOnlyOnHostHelpNoName',
                    'Stored on the remote server and sent from there only to the selected site for usage refreshes. Not used for ZCode chats (standalone ZCode CLI keeps its own sign-in; ZCode Desktop’s bundled runtime uses its own stored credential).'
                  )
                : t(
                    'auto.components.settings.ZcodePlanAccountsSection.keyStoredUsageOnlyOnHostHelp',
                    'Stored on {{host}} and sent from there only to the selected site for usage refreshes. Not used for ZCode chats (standalone ZCode CLI keeps its own sign-in; ZCode Desktop’s bundled runtime uses its own stored credential).',
                    { host: hostLabel }
                  )
            : hostLabel === null
              ? t(
                  'auto.components.settings.ZcodePlanAccountsSection.keyStoredHelp',
                  'Stored locally and sent to the selected site for usage refreshes and ZCode Coding Plan chats. Turn on usage-only mode below to keep ZCode’s own sign-in for chats.'
                )
              : !hostNamed
                ? t(
                    'auto.components.settings.ZcodePlanAccountsSection.keyStoredOnHostHelpNoName',
                    'Stored on the remote server and sent from there to the selected site for usage refreshes and ZCode Coding Plan chats. Turn on usage-only mode below to keep ZCode’s own sign-in for chats.'
                  )
                : t(
                    'auto.components.settings.ZcodePlanAccountsSection.keyStoredOnHostHelp',
                    'Stored on {{host}} and sent from there to the selected site for usage refreshes and ZCode Coding Plan chats. Turn on usage-only mode below to keep ZCode’s own sign-in for chats.',
                    { host: hostLabel }
                  )}
        </p>
      </>
    )
  }
  if (cliConfigured) {
    return (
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
    )
  }
  return (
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
  )
}
