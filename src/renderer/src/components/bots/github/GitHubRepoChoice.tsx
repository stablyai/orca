// A bot's GitHub repositories: every one its orgs give the Orca app, or only those its owner picks.
import React, { useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { setBotGitHubRepos } from '@/lib/bot-github-repos-write'
import { useBotGitHub } from '@/lib/bot-github-state'
import { useBotHostHas } from '@/lib/bot-host-status'
import type { Bot } from '../../../../../shared/bot-types'
import { BOTS_GITHUB_REPOS_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  BOT_MAX_GITHUB_REPOS,
  GitHubReposTooManyError,
  botGitHubRepos,
  parseGitHubRepoNames
} from '../../../../../shared/bots/connectors/bot-github-repos'
import { botErrorMessage } from '../core/bot-presentation'
import { BotConnectorSection } from '../connectors/bot-connector-people'

/** The row's Repositories part; on a host too old to keep the choice, only a choice it already has. */
export function GitHubReposSection({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  // A teammate the bot is shared with sees the choice; only its owner changes it.
  const takesChoice =
    useBotHostHas(bot.hostId, BOTS_GITHUB_REPOS_RUNTIME_CAPABILITY) && !bot.shareViewer
  const [open, setOpen] = useState(false)
  const chosen = botGitHubRepos(bot)
  if (!bot.github || (!takesChoice && chosen === null)) {
    return null
  }
  return (
    <BotConnectorSection
      title={t('bots.github.repos.heading', 'Repositories')}
      action={
        takesChoice ? (
          <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
            {t('bots.github.repos.change', 'Change')}
          </Button>
        ) : null
      }
    >
      <p className="mb-4 text-xs leading-5 text-muted-foreground">
        {chosen === null
          ? t(
              'bots.github.repos.all',
              'All repositories the Orca app can reach in its organizations.'
            )
          : t('bots.github.repos.only', 'Only {{repos}}', {
              repos: chosen.map((repo) => repo.fullName).join(', ')
            })}
      </p>
      {open ? <GitHubReposDialog bot={bot} onClose={() => setOpen(false)} /> : null}
    </BotConnectorSection>
  )
}

/** The repositories the Orca app lists in the bot's orgs, and those that list every one. */
function useReachableRepos(bot: Bot): { listed: readonly string[]; wholeOrgs: readonly string[] } {
  const view = useBotGitHub(bot.hostId)
  return useMemo(() => {
    const removed = bot.github?.removedInstallationIds ?? []
    const orgs =
      view.status === 'ready'
        ? view.github.installations.filter((entry) => !removed.includes(entry.installationId))
        : []
    return {
      listed: orgs.flatMap((org) => (org.repositories ?? []).map((repo) => repo.fullName)),
      wholeOrgs: orgs.flatMap((org) => (org.repositories === null ? [org.accountLogin] : []))
    }
  }, [bot.github, view])
}

const key = (name: string) => name.toLowerCase()

function GitHubReposDialog({ bot, onClose }: { bot: Bot; onClose: () => void }): React.JSX.Element {
  return <GitHubReposPicker bot={bot} reachable={useReachableRepos(bot)} onClose={onClose} />
}

/** The dialog itself, given what the Orca app lists. */
export function GitHubReposPicker({
  bot,
  reachable,
  onClose
}: {
  bot: Bot
  reachable: { listed: readonly string[]; wholeOrgs: readonly string[] }
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const saved = botGitHubRepos(bot)
  const [only, setOnly] = useState(saved !== null)
  const [picked, setPicked] = useState<string[]>(() => saved?.map((repo) => repo.fullName) ?? [])
  const [typed, setTyped] = useState('')
  const [typedError, setTypedError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Every repository the app lists, then any picked that it doesn't (typed, or from an org it lists whole).
  const rows = useMemo(() => {
    const seen = new Set<string>()
    return [...reachable.listed, ...picked].filter((name) => {
      const at = key(name)
      return seen.has(at) ? false : (seen.add(at), true)
    })
  }, [reachable.listed, picked])
  const isPicked = (name: string) => picked.some((entry) => key(entry) === key(name))
  const toggle = (name: string, on: boolean) =>
    setPicked((was) =>
      on
        ? [...was.filter((entry) => key(entry) !== key(name)), name]
        : was.filter((entry) => key(entry) !== key(name))
    )
  const tooManyText = t(
    'bots.github.repos.tooMany',
    'A bot can listen to at most {{max}} repositories. Untick some, or choose All repositories.',
    { max: BOT_MAX_GITHUB_REPOS }
  )
  const addTyped = () => {
    try {
      const names = parseGitHubRepoNames([typed])
      setPicked((was) => [
        ...was,
        ...names.filter((name) => !was.some((entry) => key(entry) === key(name)))
      ])
      setTyped('')
      setTypedError(null)
    } catch (error) {
      setTypedError(
        error instanceof GitHubReposTooManyError
          ? tooManyText
          : t(
              'bots.github.repos.badName',
              'Name each repository as owner/name, separated by commas.'
            )
      )
    }
  }
  const save = () => {
    setSaving(true)
    return setBotGitHubRepos(bot, only ? picked : null)
      .then(onClose, (error: unknown) => {
        toast.error(botErrorMessage(error))
      })
      .finally(() => setSaving(false))
  }
  const tooMany = picked.length > BOT_MAX_GITHUB_REPOS
  return (
    // Kept open while saving, so a second save can't start before this one lands.
    <Dialog open onOpenChange={(next) => (next || saving ? undefined : onClose())}>
      <DialogContent scrollable busy={saving} className="sm:max-w-md">
        <DialogHeader className="text-left">
          <DialogTitle>
            {t('bots.github.repos.title', 'Repositories {{bot}} listens to', { bot: bot.name })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.github.repos.description',
              'Mentions, events and automations in any other repository won’t reach {{bot}}, in every GitHub organization it is in. It can still act anywhere as you through gh. Repositories are matched by name: after a rename or transfer, choose it again by its new name.',
              { bot: bot.name }
            )}
          </DialogDescription>
        </DialogHeader>
        <RadioGroup
          value={only ? 'only' : 'all'}
          onValueChange={(value) => setOnly(value === 'only')}
        >
          <ReposOption value="all" title={t('bots.github.repos.allOption', 'All repositories')} />
          <ReposOption
            value="only"
            title={t('bots.github.repos.onlyOption', 'Only these repositories')}
          />
        </RadioGroup>
        {only ? (
          <div className="flex min-w-0 flex-col gap-2">
            {rows.length > 0 ? (
              <ul className="max-h-[218px] overflow-y-auto rounded-lg border border-border p-1 scrollbar-sleek">
                {rows.map((name) => (
                  <ReposCheckRow
                    key={key(name)}
                    name={name}
                    checked={isPicked(name)}
                    onChange={toggle}
                  />
                ))}
              </ul>
            ) : null}
            {reachable.wholeOrgs.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'bots.github.repos.wholeOrgs',
                  'The Orca app has every repository of {{orgs}}; add them by name.',
                  { orgs: reachable.wholeOrgs.join(', ') }
                )}
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              <Label htmlFor={inputId} className="sr-only">
                {t('bots.github.repos.addLabel', 'Repository')}
              </Label>
              <Input
                id={inputId}
                value={typed}
                placeholder={t('bots.github.repos.addPlaceholder', 'owner/name')}
                aria-invalid={typedError !== null}
                onChange={(event) => {
                  setTyped(event.target.value)
                  setTypedError(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addTyped()
                  }
                }}
              />
              <Button variant="outline" size="sm" disabled={!typed.trim()} onClick={addTyped}>
                {t('bots.github.repos.add', 'Add')}
              </Button>
            </div>
            {typedError || tooMany ? (
              <p role="alert" className="text-xs text-destructive">
                {typedError ?? tooManyText}
              </p>
            ) : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={saving || (only && (picked.length === 0 || tooMany))}
            onClick={() => void save()}
          >
            {t('bots.github.repos.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ReposOption({ value, title }: { value: string; title: string }): React.JSX.Element {
  const id = useId()
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border p-3 has-[[data-state=checked]]:border-foreground/60 has-[[data-state=checked]]:bg-accent">
      <RadioGroupItem id={id} value={value} />
      <Label htmlFor={id} variant="control">
        {title}
      </Label>
    </div>
  )
}

function ReposCheckRow({
  name,
  checked,
  onChange
}: {
  name: string
  checked: boolean
  onChange: (name: string, on: boolean) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <li className="flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-sm hover:bg-accent">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(next) => onChange(name, next === true)}
      />
      <Label htmlFor={id} variant="control" className="min-w-0 flex-1" title={name}>
        <span className="min-w-0 truncate font-normal">{name}</span>
      </Label>
    </li>
  )
}
