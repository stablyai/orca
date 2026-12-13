// A Cloud bot's project secrets (D5): which of its project's shared variables the bot's workers get.
// The same per-bot grant list as a desktop bot's (BotProjectBindingGroup), saved on the bot's policy.
// Only shared (project) values ever reach a bot; personal and one-workspace values never do.
// The list itself (CloudBotSecretGrantList) is shared with New bot, where the grants go in the create.
import { KeyRound } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Switch } from '@/components/ui/switch'
import type { PolicyView } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { SECRET_GRANTS_FEATURE, useCloudBotsFeatures } from './use-cloud-bots-features'
import { useLinkedCloudProjects } from './use-linked-cloud-projects'

export type GrantRow = { name: string; description?: string; buildStage: boolean }

type Declaration = { name: string; description?: string; stage?: string }

/**
 * The project's declared names, plus any granted name it no longer declares (so it can be removed).
 * `required`: names the bot's build was made with (from the server), listed as build-stage even when
 * this desktop's project doesn't declare them.
 */
export function cloudBotGrantRows(
  declarations: readonly Declaration[],
  granted: readonly string[],
  required: readonly string[] = []
): GrantRow[] {
  const rows: GrantRow[] = declarations.map((decl) => ({
    name: decl.name,
    ...(decl.description ? { description: decl.description } : {}),
    buildStage: decl.stage === 'build' || decl.stage === 'both' || required.includes(decl.name)
  }))
  const listed = new Set(rows.map((row) => row.name))
  for (const name of required) {
    if (!listed.has(name)) {
      rows.push({ name, buildStage: true })
      listed.add(name)
    }
  }
  for (const name of granted) {
    if (!listed.has(name)) {
      rows.push({ name, buildStage: false })
    }
  }
  return rows
}

/** One switch per name. Changing one hands back the whole new grant list. */
export function CloudBotSecretGrantList({
  title,
  detail,
  rows,
  granted,
  disabled,
  onChange,
  foot
}: {
  title: string
  detail: string
  rows: readonly GrantRow[]
  granted: readonly string[]
  disabled: boolean
  onChange?: (grants: string[]) => void
  foot?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const grantedSet = new Set(granted)
  const toggle = (name: string): void => {
    onChange?.(
      grantedSet.has(name) ? granted.filter((entry) => entry !== name) : [...granted, name]
    )
  }
  return (
    <SettingsInsetGroup
      title={t('cloudBots.settings.projectSecrets', 'Project secrets')}
      {...(foot ? { foot } : {})}
    >
      <SettingsInsetRow title={title} detail={detail} wrapDetail />
      {rows.map((row) => (
        <SettingsInsetRow
          key={row.name}
          icon={<KeyRound />}
          title={row.name}
          detail={
            row.description ??
            (row.buildStage
              ? t(
                  'cloudBots.settings.secretBuildStage',
                  'Used during setup: the bot runs on a build made with it only when it’s on.'
                )
              : undefined)
          }
          end={
            <Switch
              size="compact"
              checked={grantedSet.has(row.name)}
              disabled={disabled || !onChange}
              aria-label={row.name}
              onCheckedChange={() => toggle(row.name)}
            />
          }
        />
      ))}
    </SettingsInsetGroup>
  )
}

export function CloudBotProjectSecretsGroup({
  policy,
  canEdit,
  saving,
  onSave
}: {
  policy: PolicyView
  canEdit: boolean
  saving: boolean
  /** Saves the whole grant list on a new policy revision. */
  onSave?: (grants: string[]) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const features = useCloudBotsFeatures()
  // The bot's environment is a Cloud project; this desktop's project linked to it holds the names.
  const project = useLinkedCloudProjects().byCloudId.get(policy.environment.environmentId) ?? null
  const granted = policy.environment.secretGrants ?? []
  const rows = cloudBotGrantRows(project?.config?.secretDeclarations ?? [], granted)
  // A connector from before grants would refuse the field: show nothing until it says it serves them.
  if (rows.length === 0 || !features?.has(SECRET_GRANTS_FEATURE)) {
    return null
  }
  return (
    <CloudBotSecretGrantList
      title={project?.displayName ?? t('cloudBots.settings.projectSecretsProject', 'Project')}
      detail={t(
        'cloudBots.settings.projectSecretsGrantDetail',
        'Off by default. Its workers get the project’s shared value for each secret you turn on. Anyone who can message this bot can get those values. Changes apply to new runs.'
      )}
      rows={rows}
      granted={granted}
      disabled={!canEdit || saving}
      {...(onSave ? { onChange: onSave } : {})}
    />
  )
}
