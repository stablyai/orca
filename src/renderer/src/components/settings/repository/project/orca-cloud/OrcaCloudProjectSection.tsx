// Project Settings → Orca Cloud: Orca Cloud as one more place this project runs. Turning it on
// creates the project in Orca Cloud (or links the one for the same repository); after that its
// repository, variables and declared secrets follow this desktop.
import { Cloud } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../../../../ui/button'
import { InlineError } from '../../../../ui/inline-error'
import { SettingsBadge } from '../../../form-controls/SettingsFormControls'
import { SettingsGroup } from '../../../section-layout/SettingsGroup'
import type { OrcaCloudProjectStatus } from '../../../../../../../shared/hosted-sandbox/cloud-project-api'
import type { OrcaCloudProjectRefusal } from '../../../../../../../shared/project/cloud/project-cloud-link'
import type { Project } from '../../../../../../../shared/project/project-types'
import { useOrcaCloudProjectHost, type OrcaCloudProjectHost } from './use-orca-cloud-project'
import { OrcaCloudProjectEnvironment } from './OrcaCloudProjectEnvironment'
import { PROJECT_ORCA_CLOUD_ANCHOR } from '../../../orca-cloud/orca-cloud-environments-move'

function refusalCopy(refusal: OrcaCloudProjectRefusal, t: Translate): string {
  return refusal === 'multi_repo'
    ? t(
        'settings.project.orcaCloud.refusedMultiRepo',
        'Orca Cloud runs projects with one repository for now. This project has more than one.'
      )
    : t(
        'settings.project.orcaCloud.refusedNoGithub',
        'Orca Cloud needs the project’s repository on GitHub. Add its GitHub remote first.'
      )
}

function StatusBody({
  status,
  host
}: {
  status: OrcaCloudProjectStatus
  host: OrcaCloudProjectHost
}): React.JSX.Element {
  const t = useTranslate()
  const row = (text: React.ReactNode, actions?: React.ReactNode): React.JSX.Element => (
    <div data-settings-row="" className="flex items-center gap-3 py-3">
      <div className="min-w-0 flex-1 text-sm text-muted-foreground">{text}</div>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  )
  const turnOff = (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      disabled={host.busy !== null}
      onClick={() => void host.unlink()}
    >
      {t('settings.project.orcaCloud.turnOff', 'Turn off')}
    </Button>
  )
  switch (status.state) {
    case 'refused':
      return row(refusalCopy(status.refusal, t), status.linkedProjectId ? turnOff : null)
    case 'unlinked': {
      const canTurnOn = status.match !== null || status.canAdmin
      const turnOn = row(
        status.match
          ? t(
              'settings.project.orcaCloud.linkExisting',
              'Uses the Orca Cloud project “{{name}}”, which has the same repository.',
              { name: status.match.name }
            )
          : status.canAdmin
            ? t(
                'settings.project.orcaCloud.createNew',
                'Creates this project in Orca Cloud with its repository, variables and declared secrets.'
              )
            : t(
                'settings.project.orcaCloud.askAdmin',
                'Ask an owner or admin to turn on Orca Cloud for this project.'
              ),
        canTurnOn ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={host.busy !== null}
            onClick={() => void host.link()}
          >
            {t('settings.project.orcaCloud.turnOn', 'Turn on Orca Cloud')}
          </Button>
        ) : null
      )
      return canTurnOn ? (
        <>
          {turnOn}
          <InlineError
            tone="warning"
            layout="line"
            title={t(
              'settings.project.orcaCloud.variablesVisible',
              'Variables in this project will be visible to your team in Orca Cloud. Use secrets for keys and tokens.'
            )}
          />
        </>
      ) : (
        turnOn
      )
    }
    case 'missing':
      return row(
        t(
          'settings.project.orcaCloud.missing',
          'This project no longer exists in Orca Cloud, or it belongs to another team.'
        ),
        turnOff
      )
    case 'linked':
      return (
        <>
          {row(
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="truncate text-foreground">{status.project.name}</span>
              <span className="truncate font-mono text-xs">{status.project.repos.join(', ')}</span>
              <SyncBadge status={status} />
            </span>,
            <>
              {status.sync.state === 'pending' ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={host.busy !== null}
                  onClick={() => void host.sync()}
                >
                  {t('settings.project.orcaCloud.syncNow', 'Sync now')}
                </Button>
              ) : null}
              {turnOff}
            </>
          )}
          {status.sync.state === 'pending' && status.sync.error ? (
            <InlineError title={status.sync.error.message} layout="line" />
          ) : null}
          {status.sync.state === 'read-only'
            ? row(
                t(
                  'settings.project.orcaCloud.readOnly',
                  'Only owners and admins can change this project in Orca Cloud, so your changes stay on this computer.'
                )
              )
            : null}
          {status.localOnlyNames.length > 0
            ? row(
                t(
                  'settings.project.orcaCloud.localOnly',
                  'These variables stay on this computer because Orca Cloud manages them or takes them only as secrets: {{names}}',
                  { names: status.localOnlyNames.join(', ') }
                )
              )
            : null}
        </>
      )
  }
}

function SyncBadge({
  status
}: {
  status: Extract<OrcaCloudProjectStatus, { state: 'linked' }>
}): React.JSX.Element {
  const t = useTranslate()
  switch (status.sync.state) {
    case 'in-sync':
      return (
        <SettingsBadge tone="accent">
          {t('settings.project.orcaCloud.inSync', 'Up to date')}
        </SettingsBadge>
      )
    case 'pending':
      return (
        <SettingsBadge tone="muted">
          {t('settings.project.orcaCloud.pending', 'Changes not in Orca Cloud yet')}
        </SettingsBadge>
      )
    case 'read-only':
      return (
        <SettingsBadge tone="muted">
          {t('settings.project.orcaCloud.readOnlyBadge', 'View only')}
        </SettingsBadge>
      )
  }
}

export function OrcaCloudProjectSection({ project }: { project: Project }): React.JSX.Element {
  const t = useTranslate()
  const host = useOrcaCloudProjectHost(project)
  const title = t('settings.project.orcaCloud.title', 'Orca Cloud')
  return (
    // The anchor old Cloud environments links land on (orca-cloud-environments-move.ts).
    <div id={PROJECT_ORCA_CLOUD_ANCHOR} className="space-y-7">
      <SettingsGroup
        title={
          <span className="inline-flex items-center gap-2">
            <Cloud className="size-4 text-muted-foreground" />
            {title}
          </span>
        }
        description={t(
          'settings.project.orcaCloud.description',
          'Run this project’s workspaces in Orca Cloud with the same repository, variables and secrets.'
        )}
      >
        {host.status ? (
          <StatusBody status={host.status} host={host} />
        ) : (
          <div data-settings-row="" className="py-3 text-sm text-muted-foreground">
            {host.error ? null : t('settings.project.orcaCloud.loading', 'Checking Orca Cloud…')}
          </div>
        )}
        {host.error ? <InlineError title={host.error.message} layout="line" /> : null}
      </SettingsGroup>
      {host.status?.state === 'linked' ? (
        <OrcaCloudProjectEnvironment cloudProjectId={host.status.project.id} />
      ) : null}
      {host.status?.state === 'linked' ? (
        // Values moved to the Secrets section, where Orca Cloud is one of the hosts.
        <div className="text-sm text-muted-foreground">
          {t(
            'settings.project.orcaCloud.secretsMoved',
            'Set secret values in Secrets & environment: pick Orca Cloud as the host.'
          )}
        </div>
      ) : null}
    </div>
  )
}
