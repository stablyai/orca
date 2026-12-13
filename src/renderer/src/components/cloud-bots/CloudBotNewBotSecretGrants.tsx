// New bot → Orca Cloud on a build made with secrets: the grant list, in the form, so the create carries
// the grants and the bot never exists there without them (D5). Every build-stage name must be on to
// create; other names the linked project declares can be turned on too. Values never show here, and only
// the project's shared values ever reach the bot: never a personal or one-workspace value.
import { useTranslate } from '@/i18n/use-translate'
import { CloudBotSecretGrantList, cloudBotGrantRows } from './CloudBotProjectSecretsGroup'
import type { CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import { useLinkedCloudProjects } from './use-linked-cloud-projects'

export function CloudBotNewBotSecretGrants({
  form
}: {
  form: Pick<CloudBotNewBotForm, 'environment' | 'secrets' | 'values' | 'setValues'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const linked = useLinkedCloudProjects()
  const { environment, secrets, values } = form
  if (!environment || !secrets.grantsUsable || secrets.required.length === 0) {
    return null
  }
  const project = linked.byCloudId.get(environment.environmentId) ?? null
  const rows = cloudBotGrantRows(
    project?.config?.secretDeclarations ?? [],
    values.secretGrants,
    secrets.required
  )
  return (
    <CloudBotSecretGrantList
      title={project?.displayName ?? environment.name}
      detail={t(
        'cloudBots.new.secretGrantsDetail',
        'This build was made with secrets. Turn on each one it needs: the bot’s workers get the project’s shared value for it. Anyone who can message this bot can get those values.'
      )}
      rows={rows}
      granted={values.secretGrants}
      disabled={false}
      onChange={(secretGrants) => form.setValues({ secretGrants })}
      {...(secrets.missing.length > 0
        ? {
            foot: t(
              'cloudBots.new.secretGrantsMissing',
              'Turn on {{names}} to create the bot here.',
              {
                names: secrets.missing.join(', ')
              }
            )
          }
        : {})}
    />
  )
}
