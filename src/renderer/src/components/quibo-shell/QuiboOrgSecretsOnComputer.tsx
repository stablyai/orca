import type React from 'react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import { QuiboAgentSecretSwitch } from './QuiboAgentSecretSwitch'
import { QuiboSecretGroup } from './QuiboSecretGroup'
import { formatComputerName } from './QuiboTopBar'
import { useQuiboSecretProblem } from './use-quibo-secret-problem'
import { useQuiboSecrets } from './use-quibo-secrets'

/** The organisation's own secrets on one computer that has it. */
export function QuiboOrgSecretsOnComputer({
  orgName,
  entry
}: {
  orgName: string
  entry: QuiboPipelineComputer
}): React.JSX.Element {
  const t = useTranslate()
  const { target } = entry.computer
  const computer =
    target.kind === 'local'
      ? t('quibo.shell.apps.thisComputer', 'this computer')
      : formatComputerName(entry.name)
  const reading = useQuiboSecrets(target, orgName)
  const describeProblem = useQuiboSecretProblem(computer)
  const { answer } = reading
  if (!answer) {
    return (
      <DelayedLoadingStatus label={t('quibo.shell.apps.secrets.loading', 'Loading secrets…')} />
    )
  }
  if (answer.status !== 'ready') {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="min-w-0 text-settings-detail text-muted-foreground">
          {describeProblem(answer)}
        </p>
        <Button size="sm" variant="outline" onClick={reading.reload}>
          {t('quibo.shell.retry', 'Retry')}
        </Button>
      </div>
    )
  }
  return (
    <div className="space-y-2" data-testid="quibo-org-secrets">
      <QuiboSecretGroup
        title={t(
          'quibo.shell.secrets.organisationTitle',
          'Organisation secrets · {{organisation}}',
          {
            organisation: orgName
          }
        )}
        description={t(
          'quibo.shell.secrets.savedOn',
          'Saved on {{computer}} only, sealed by its operating system.',
          { computer }
        )}
        addLabel={t('quibo.shell.secrets.addOrganisation', 'Add org secret')}
        place={{ orgName }}
        target={target}
        computer={computer}
        secrets={answer.organisation}
        reading={reading}
        state={answer}
      />
      <QuiboAgentSecretSwitch
        orgName={orgName}
        target={target}
        computer={computer}
        onChanged={reading.refresh}
      />
      {answer.deliveryIncomplete ? (
        <p role="status" className="text-xs text-status-warning-text">
          {t(
            'quibo.shell.secrets.deliveryIncomplete',
            'Some apps do not have the latest organisation secrets yet. Quibo must first read the apps of every organisation on that computer, and tries again while it is open there.'
          )}
        </p>
      ) : null}
    </div>
  )
}
