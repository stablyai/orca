// New bot → Orca Cloud on a Cloud project with several repositories: which of them the bot works in.
// The bot's own repository is always in; the project's others are opt-in. Shown only where the
// connector accepts several (x-orca-cloud-bots-features `multi-repo`), so an older connector never sees
// a policy field it would refuse.
import React from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { MULTI_REPO_BOTS_FEATURE } from './cloud-bot-project-repos'
import type { CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import { useCloudBotsFeatures } from './use-cloud-bots-features'

export function CloudBotProjectReposField({
  form,
  multiRepo
}: {
  form: CloudBotNewBotForm
  /** Fixtures pin it; otherwise the connector's advertised features decide. */
  multiRepo?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const features = useCloudBotsFeatures()
  const on = multiRepo ?? features?.has(MULTI_REPO_BOTS_FEATURE) === true
  const { repo, otherRepos, values } = form
  if (!on || !repo || otherRepos.length === 0) {
    return null
  }
  const toggle = (githubRepoId: number, checked: boolean): void => {
    const rest = values.extraRepoIds.filter((id) => id !== githubRepoId)
    form.setValues({ extraRepoIds: checked ? [...rest, githubRepoId] : rest })
  }
  const blocked = form.extras.length > 0 && (values.publish.approval || values.publish.merge)
  return (
    <div className="space-y-1">
      <Label variant="settings">
        {t('cloudBots.new.projectRepos', 'Repositories in this project')}
      </Label>
      <ul className="space-y-1 rounded-md border border-border px-3 py-2">
        <li className="flex items-center gap-2 text-xs">
          <Checkbox checked disabled aria-label={repo.fullName} />
          <span className="min-w-0 flex-1 truncate font-mono">{repo.fullName}</span>
          <span className="shrink-0 text-muted-foreground">
            {t('cloudBots.new.projectReposMain', 'Always')}
          </span>
        </li>
        {otherRepos.map((other) => (
          <li key={other.githubRepoId}>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={values.extraRepoIds.includes(other.githubRepoId)}
                onCheckedChange={(checked) => toggle(other.githubRepoId, checked === true)}
              />
              <span className="min-w-0 flex-1 truncate font-mono">{other.fullName}</span>
            </label>
          </li>
        ))}
      </ul>
      <p className="text-2xs text-muted-foreground">
        {t(
          'cloudBots.new.projectReposHint',
          'Each task can change any of these. Every repository it changes gets its own pull request; the bot can’t reach the project’s other repositories.'
        )}
      </p>
      {blocked ? (
        <p role="alert" className="text-2xs text-destructive">
          {t(
            'cloudBots.new.projectReposPublish',
            'A bot on several repositories opens its pull requests itself: turn off approval and auto-merge under Pull requests.'
          )}
        </p>
      ) : null}
    </div>
  )
}
