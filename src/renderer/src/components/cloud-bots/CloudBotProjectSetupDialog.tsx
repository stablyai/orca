// New bot → Orca Cloud: set up the picked repository's Cloud project over the New bot dialog, which
// stays open underneath, so its name, instructions and choices are kept whatever happens here. One
// click makes (or turns on) the project; then the same environment editor Project › Orca Cloud embeds
// takes the install script, machine size and builds.
import React from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { CloudEnvironmentSection } from '../cloud-environment/CloudEnvironmentSection'
import type { RepoOption } from './cloud-bot-repo-options'
import { useCloudBotProjectSetup, type CloudBotProjectSetup } from './use-cloud-bot-project-setup'

function StartStep({
  setup,
  repo
}: {
  setup: CloudBotProjectSetup
  repo: Pick<RepoOption, 'fullName'>
}): React.JSX.Element {
  const t = useTranslate()
  const { route } = setup
  if (!route) {
    return <Skeleton className="h-16 w-full" />
  }
  const line =
    route.kind === 'link'
      ? t(
          'cloudBots.setup.linkLine',
          'Turns on Orca Cloud for your project “{{name}}”, with its repository, variables and declared secrets.',
          { name: route.project.displayName }
        )
      : t('cloudBots.setup.createLine', 'Creates the Orca Cloud project “{{name}}” for {{repo}}.', {
          name: route.name,
          repo: repo.fullName
        })
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border px-3 py-2.5">
        <p className="min-w-48 flex-1 text-sm text-muted-foreground">{line}</p>
        <Button type="button" size="sm" disabled={setup.busy} onClick={() => void setup.start()}>
          {setup.busy ? <Loader2 className="motion-safe:animate-spin" aria-hidden /> : null}
          {route.kind === 'link'
            ? t('cloudBots.setup.turnOn', 'Turn on Orca Cloud')
            : t('cloudBots.setup.create', 'Create project')}
        </Button>
      </div>
      {setup.error ? (
        <InlineError
          title={t('cloudBots.setup.failedTitle', 'Couldn’t set up {{repo}}.', {
            repo: repo.fullName
          })}
          detail={setup.error}
          layout="line"
        />
      ) : null}
    </div>
  )
}

function SetupBody({
  repo,
  baseBranch,
  onCreated,
  onDone
}: {
  repo: Pick<RepoOption, 'fullName'>
  baseBranch: string
  onCreated: (environmentId: string) => void
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const setup = useCloudBotProjectSetup(repo, baseBranch, onCreated)
  const orgId = useAppStore((s) => s.orcaProfileAuthStatus?.cloud?.activeOrgId ?? null)
  const userId = useAppStore((s) => s.orcaProfileAuthStatus?.cloud?.userId ?? null)
  const ready = setup.environmentId !== null
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t('cloudBots.setup.title', 'Set up {{repo}} on Orca Cloud', { repo: repo.fullName })}
        </DialogTitle>
        <DialogDescription>
          {ready
            ? t(
                'cloudBots.setup.readyDescription',
                'The bot can use this project now. Add an install script so each run starts with dependencies installed.'
              )
            : t(
                'cloudBots.setup.description',
                'Bots run in an Orca Cloud project: the repository, its install script and a saved build.'
              )}
        </DialogDescription>
      </DialogHeader>
      {setup.environmentId ? (
        <CloudEnvironmentSection
          key={setup.environmentId}
          orgId={orgId}
          viewerUserId={userId}
          environmentId={setup.environmentId}
        />
      ) : (
        <StartStep setup={setup} repo={repo} />
      )}
      <DialogFooter>
        <Button type="button" variant={ready ? 'default' : 'outline'} size="sm" onClick={onDone}>
          {ready
            ? t('cloudBots.setup.backToBot', 'Back to the bot')
            : t('cloudBots.setup.cancel', 'Cancel')}
        </Button>
      </DialogFooter>
    </>
  )
}

export function CloudBotProjectSetupDialog({
  open,
  onOpenChange,
  repo,
  baseBranch,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  repo: Pick<RepoOption, 'fullName'>
  baseBranch: string
  /** The new Cloud project exists: the New bot form re-reads its options and picks it. */
  onCreated: (environmentId: string) => void
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="list" className="sm:max-w-3xl" scrollable>
        {/* Mounted per opening, so a closed attempt's error never shows on the next one. */}
        {open ? (
          <SetupBody
            repo={repo}
            baseBranch={baseBranch}
            onCreated={onCreated}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
