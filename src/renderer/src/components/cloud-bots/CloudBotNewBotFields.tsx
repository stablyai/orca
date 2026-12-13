// New bot with Orca Cloud picked: where the bot works and how its work reaches GitHub. It replaces
// the Agent field: a cloud bot runs Claude Code on its own machine, never on a computer of yours.
import React from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { InlineError } from '@/components/ui/inline-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useTranslate } from '@/i18n/use-translate'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { CloudBotRepoPicker } from './CloudBotRepoPicker'
import { CloudBotProjectReposField } from './CloudBotProjectReposField'
import { CloudBotAgentLoginConsent } from './CloudBotAgentLoginConsent'
import { CloudBotPublishPolicyFields, cloudBotPublishSummary } from './CloudBotPublishPolicyFields'
import type { CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import { useLinkedCloudProjects } from './use-linked-cloud-projects'
import { NEW_CLOUD_BOT_AGENT } from './cloud-bot-login-provider'
import { CloudBotProjectSetupDialog } from './CloudBotProjectSetupDialog'
import { environmentPickable } from './cloud-bot-new-bot-secrets'
import { CloudBotNewBotSecretGrants } from './CloudBotNewBotSecretGrants'

function FieldNote({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="text-2xs text-muted-foreground">{children}</p>
}

function RepoField({ form }: { form: CloudBotNewBotForm }): React.JSX.Element {
  const t = useTranslate()
  const { load } = form
  const label = (
    <Label variant="settings" htmlFor="cloud-bot-repo">
      {t('cloudBots.new.repo', 'Repository')}
    </Label>
  )
  if (load.state === 'loading') {
    return (
      <div className="space-y-1">
        {label}
        <Skeleton className="h-9 w-full" />
      </div>
    )
  }
  if (load.state === 'error') {
    return (
      <div className="space-y-1">
        {label}
        <InlineError
          density="compact"
          title={t('cloudBots.new.reposFailed', 'Couldn’t load repositories.')}
          detail={cloudBotsFailureCopy(load.failure, t)}
          retryLabel={t('cloudBots.retry', 'Retry')}
          onRetry={form.reload}
        />
      </div>
    )
  }
  if (load.repos.length === 0) {
    const { installUrl } = load
    return (
      <div className="space-y-1">
        {label}
        <div className="flex items-center gap-2 rounded-md border border-dashed border-border px-3 py-2">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {t(
              'cloudBots.new.noRepos',
              'No repositories yet. Install the Orca GitHub app on the repository this bot works in.'
            )}
          </p>
          {installUrl ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => openAppHttpLink(installUrl, { destination: 'system' })}
            >
              {t('cloudBots.new.installApp', 'Install on GitHub')}
            </Button>
          ) : null}
        </div>
      </div>
    )
  }
  return (
    <div className="space-y-1">
      {label}
      <CloudBotRepoPicker
        id="cloud-bot-repo"
        repos={load.repos}
        value={form.values.repoId}
        onChange={form.pickRepo}
      />
    </div>
  )
}

function EnvironmentField({ form }: { form: CloudBotNewBotForm }): React.JSX.Element | null {
  const linked = useLinkedCloudProjects()
  // The repo "Set up" was opened for. The dialog sits outside the field's branches: once the new
  // project is listed the field becomes a picker, and the dialog has to stay open across that.
  const [setupRepo, setSetupRepo] = React.useState<{ fullName: string } | null>(null)
  const { repo } = form
  if (!repo) {
    return null
  }
  return (
    <>
      <EnvironmentFieldBody
        form={form}
        linkedName={(id) => linked.byCloudId.get(id)?.displayName}
        onSetUp={() => setSetupRepo({ fullName: repo.fullName })}
      />
      {setupRepo ? (
        <CloudBotProjectSetupDialog
          open
          onOpenChange={(open) => (open ? undefined : setSetupRepo(null))}
          repo={setupRepo}
          baseBranch={form.values.baseBranch}
          onCreated={form.refresh}
        />
      ) : null}
    </>
  )
}

function EnvironmentFieldBody({
  form,
  linkedName,
  onSetUp
}: {
  form: CloudBotNewBotForm
  linkedName: (cloudProjectId: string) => string | undefined
  onSetUp: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { repo, environment, secrets } = form
  if (!repo) {
    return null
  }
  const label = (
    <Label variant="settings" htmlFor="cloud-bot-environment">
      {t('cloudBots.new.projectOrEnvironment', 'Project')}
    </Label>
  )
  if (repo.environments.length === 0) {
    return (
      <div className="min-w-0 space-y-1">
        {label}
        <div className="flex h-9 items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {t('cloudBots.new.noEnvironment', 'None for this repository')}
          </p>
          <Button type="button" variant="outline" size="xs" onClick={onSetUp}>
            {t('cloudBots.new.setUpEnvironment', 'Set up')}
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div className="min-w-0 space-y-1">
      {label}
      <Select
        value={form.values.environmentId ?? undefined}
        // Grants belong to the build they were picked for: another one starts with none.
        onValueChange={(environmentId) => form.setValues({ environmentId, secretGrants: [] })}
      >
        <SelectTrigger
          id="cloud-bot-environment"
          className="w-full"
          aria-invalid={
            (environment && !environmentPickable(environment, secrets.grantsUsable)) || undefined
          }
        >
          <SelectValue placeholder={t('cloudBots.new.pickEnvironment', 'Pick one')} />
        </SelectTrigger>
        <SelectContent>
          {repo.environments.map((env) => {
            // A Cloud project reads as the desktop project linked to it.
            const name = linkedName(env.environmentId) ?? env.name
            return (
              <SelectItem
                key={env.environmentId}
                value={env.environmentId}
                disabled={!environmentPickable(env, secrets.grantsUsable)}
              >
                {env.hasSecrets
                  ? t('cloudBots.new.environmentHasSecrets', '{{name}} (has secrets)', { name })
                  : name}
              </SelectItem>
            )
          })}
        </SelectContent>
      </Select>
      <SecretsNote form={form} />
      {environment && !environment.activeBuildId ? (
        <FieldNote>
          {t('cloudBots.new.environmentNotBuilt', 'Not built yet; the first run builds it.')}
        </FieldNote>
      ) : null}
    </div>
  )
}

/** Why a build with secrets can't be picked here, naming its secrets when the server lists them. */
function SecretsNote({ form }: { form: CloudBotNewBotForm }): React.JSX.Element | null {
  const t = useTranslate()
  const locked = (form.repo?.environments ?? []).filter(
    (env) => !environmentPickable(env, form.secrets.grantsUsable)
  )
  if (locked.length === 0) {
    return null
  }
  const names = [...new Set(locked.flatMap((env) => env.secretNames ?? []))]
  return (
    <FieldNote>
      {names.length > 0
        ? t(
            'cloudBots.new.environmentSecretsUnavailable',
            'Built with secrets ({{names}}). Bots on this Orca Cloud can’t be granted secrets yet.',
            { names: names.join(', ') }
          )
        : t(
            'cloudBots.new.environmentSecretsHint',
            'Environments with secret env vars can’t be used by bots.'
          )}
    </FieldNote>
  )
}

export function CloudBotNewBotFields({ form }: { form: CloudBotNewBotForm }): React.JSX.Element {
  const t = useTranslate()
  const { repo, values } = form
  return (
    <div className="space-y-3">
      <RepoField form={form} />
      {repo ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
          <div className="min-w-0 space-y-1">
            <Label variant="settings" htmlFor="cloud-bot-base-branch">
              {t('cloudBots.new.baseBranch', 'Base branch')}
            </Label>
            <Input
              id="cloud-bot-base-branch"
              variant="code"
              autoComplete="off"
              spellCheck={false}
              value={values.baseBranch}
              onChange={(event) => form.setValues({ baseBranch: event.target.value })}
            />
          </div>
          <EnvironmentField form={form} />
        </div>
      ) : null}
      <CloudBotNewBotSecretGrants form={form} />
      <CloudBotProjectReposField form={form} />
      <CloudBotAgentLoginConsent
        agent={NEW_CLOUD_BOT_AGENT}
        link={form.link}
        consented={values.consented}
        onConsentedChange={(consented) => form.setValues({ consented })}
      />
      <Collapsible>
        <div className="rounded-lg border border-border">
          <CollapsibleTrigger variant="summary">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium">
                {t('cloudBots.new.pullRequests', 'Pull requests')}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {cloudBotPublishSummary(values.publish, t)}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1 text-xs">
              {t('bots.new.change', 'Change')}
              <ChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
            </span>
          </CollapsibleTrigger>
          <CollapsibleContent animation="height">
            <div className="px-2.5 pt-1 pb-3">
              <CloudBotPublishPolicyFields
                value={values.publish}
                onChange={(publish) => form.setValues({ publish })}
                baseBranch={values.baseBranch}
                creating
              />
            </div>
          </CollapsibleContent>
        </div>
      </Collapsible>
    </div>
  )
}
