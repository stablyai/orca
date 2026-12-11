// A Cloud bot's project secrets (D5): which of its project's shared variables the bot's workers get.
// The same per-bot grant list as a desktop bot's (BotProjectBindingGroup), saved on the bot's policy.
// Only shared (project) values ever reach a bot; personal and one-workspace values never do.
import { KeyRound } from 'lucide-react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { Switch } from '@/components/ui/switch'
import type { PolicyView } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { orcaCloudProjectIdOf } from '../../../../shared/project/cloud/project-cloud-link'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { SECRET_GRANTS_FEATURE, useCloudBotsFeatures } from './use-cloud-bots-features'

type GrantRow = { name: string; description?: string; buildStage: boolean }

/** The project's declared names, plus any granted name it no longer declares (so it can be removed). */
export function cloudBotGrantRows(
  declarations: readonly { name: string; description?: string; stage?: string }[],
  granted: readonly string[]
): GrantRow[] {
  const rows: GrantRow[] = declarations.map((decl) => ({
    name: decl.name,
    ...(decl.description ? { description: decl.description } : {}),
    buildStage: decl.stage === 'build' || decl.stage === 'both'
  }))
  const declared = new Set(rows.map((row) => row.name))
  for (const name of granted) {
    if (!declared.has(name)) {
      rows.push({ name, buildStage: false })
    }
  }
  return rows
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
  const projects = useAppStore((state) => state.projects)
  const features = useCloudBotsFeatures()
  // The bot's environment is a Cloud project; this desktop's project linked to it holds the names.
  const project =
    projects.find((entry) => orcaCloudProjectIdOf(entry) === policy.environment.environmentId) ??
    null
  const granted = policy.environment.secretGrants ?? []
  const rows = cloudBotGrantRows(project?.config?.secretDeclarations ?? [], granted)
  // A connector from before grants would refuse the field: show nothing until it says it serves them.
  if (rows.length === 0 || !features?.has(SECRET_GRANTS_FEATURE)) {
    return null
  }
  const grantedSet = new Set(granted)
  const toggle = (name: string): void => {
    const next = grantedSet.has(name)
      ? granted.filter((entry) => entry !== name)
      : [...granted, name]
    onSave?.(next)
  }
  return (
    <SettingsInsetGroup title={t('cloudBots.settings.projectSecrets', 'Project secrets')}>
      <SettingsInsetRow
        title={project?.displayName ?? t('cloudBots.settings.projectSecretsProject', 'Project')}
        detail={t(
          'cloudBots.settings.projectSecretsGrantDetail',
          'Off by default. Its workers get the project’s shared value for each secret you turn on. Anyone who can message this bot can get those values. Changes apply to new runs.'
        )}
        wrapDetail
      />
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
              disabled={!canEdit || saving || !onSave}
              aria-label={row.name}
              onCheckedChange={() => toggle(row.name)}
            />
          }
        />
      ))}
    </SettingsInsetGroup>
  )
}
