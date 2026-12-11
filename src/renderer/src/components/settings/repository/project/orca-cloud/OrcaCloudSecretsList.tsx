// Project Settings → Secrets with Orca Cloud picked as the host: one row per declared name, with the
// project's shared value and your own. Orca Cloud is one more place the project's secrets resolve, so
// it reuses the Secrets section rather than a page of its own (projects on Orca Cloud, D3/D4).
import { useTranslate } from '@/i18n/use-translate'
import { InlineError } from '../../../../ui/inline-error'
import { SettingsGroupScrollRows } from '../../../section-layout/SettingsGroup'
import type { Project } from '../../../../../../../shared/project/project-types'
import { orcaCloudProjectIdOf } from '../../../../../../../shared/project/cloud/project-cloud-link'
import type { HostComboboxOption } from '@/components/host-picker/HostCombobox'
import type { Translate } from '@/i18n/use-translate'
import { canWriteScopes, OrcaCloudSecretRow } from './OrcaCloudSecretRow'
import { useOrcaCloudProjectHost, useOrcaCloudProjectsAvailable } from './use-orca-cloud-project'

/** Not an execution host id, so it never reaches the binding store: Orca Cloud keeps its own values. */
export const ORCA_CLOUD_SECRETS_TARGET = 'orca-cloud'

/** The Orca Cloud entry for the Secrets host picker, once the project runs on Orca Cloud. */
export function useOrcaCloudSecretsOption(
  project: Project | null,
  t: Translate
): HostComboboxOption | null {
  const available = useOrcaCloudProjectsAvailable() === true
  if (!available || !orcaCloudProjectIdOf(project)) {
    return null
  }
  return {
    id: ORCA_CLOUD_SECRETS_TARGET,
    label: t('settings.project.orcaCloud.title', 'Orca Cloud'),
    description: t(
      'settings.project.orcaCloud.secretsHostDetail',
      'Values Orca Cloud keeps for this project’s cloud workspaces and bots'
    )
  }
}

export function OrcaCloudSecretsList({
  project,
  names,
  label
}: {
  project: Project
  /** Declared names, as the Secrets section lists them (project config and orca.yaml). */
  names: readonly string[]
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const host = useOrcaCloudProjectHost(project)
  const byName = new Map(host.variables?.variables.map((entry) => [entry.name, entry]) ?? [])
  const canWrite = host.variables
    ? canWriteScopes(host.variables)
    : { project: false, personal: false }
  const connectors = project.config?.secretConnectors
  const external = Boolean(
    connectors?.awsSecretsManager?.enabled || connectors?.onepassword?.enabled
  )
  // D10: Orca Cloud reads neither provider yet, so say which names still need a value here.
  const unset = names.filter((name) => (byName.get(name)?.workspace ?? null) === null)
  return (
    <>
      <div data-settings-row="" className="py-2.5 text-xs text-muted-foreground">
        {t(
          'settings.project.orcaCloud.secretsDescriptionScopes',
          'Values are write-only. A workspace uses the closest value: one set for that workspace, then yours, then the project’s shared value. Bots get only shared values you grant them.'
        )}
      </div>
      {external && unset.length > 0 ? (
        <InlineError
          tone="warning"
          layout="line"
          title={t(
            'settings.project.orcaCloud.externalProviders',
            'Orca Cloud doesn’t read AWS Secrets Manager or 1Password. Set these here: {{names}}',
            { names: unset.join(', ') }
          )}
        />
      ) : null}
      {host.variables === null && !host.error ? (
        <div data-settings-row="" className="py-3 text-sm text-muted-foreground">
          {t('settings.project.orcaCloud.loading', 'Checking Orca Cloud…')}
        </div>
      ) : (
        <SettingsGroupScrollRows rowCount={names.length} label={label}>
          {names.map((name) => (
            <OrcaCloudSecretRow
              key={name}
              name={name}
              variable={byName.get(name)}
              canWrite={canWrite}
              host={host}
            />
          ))}
        </SettingsGroupScrollRows>
      )}
      {host.error ? <InlineError title={host.error.message} layout="line" /> : null}
    </>
  )
}
