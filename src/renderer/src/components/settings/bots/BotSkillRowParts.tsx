// The pieces Settings › Skills rows share: a skill count, a row with nothing to open, a skill list
// and a folder line with Open folder.
import React, { useId, useState } from 'react'
import { Folder, LoaderCircle, Search, Trash2 } from 'lucide-react'
import { handlePaletteButtonKeyDown } from '@/lib/keyboard/palette-button-keydown'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { BotSkillProjectView } from '#shared/bots/skills/bot-skill-projects'
import type { Bot } from '#shared/bot-types'
import { visibleWithOverflow } from '#shared/list-overflow'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { useSharedBotProjects } from '@/components/bots/settings-view/use-shared-bot-projects'
import { useHostProjectsCatalog } from '../mcp-servers/use-mcp-host-workspaces'

const SHOWN_SKILLS = 5

export function skillCount(count: number): string {
  return translate('settings.bots.skills.count', '{{count}} skills', {
    count,
    defaultValue_one: '{{count}} skill'
  })
}

/** A row that never opens: a project with nothing to list. */
export function PlainRow(props: {
  icon: React.ReactNode
  name: string
  description: string
  trailing: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
        {props.icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{props.name}</p>
        <p className="text-xs text-muted-foreground">{props.description}</p>
      </div>
      {props.trailing}
    </div>
  )
}

/** `id` tells two skills of one name apart. */
export type ListedSkill = { id: string; name: string; description: string | null; label?: string }

export function SkillList({ skills }: { skills: readonly ListedSkill[] }): React.JSX.Element {
  const t = useTranslate()
  const listId = useId()
  const [all, setAll] = useState(false)
  const [query, setQuery] = useState('')
  const searchable = skills.length >= SHOWN_SKILLS * 2
  const searchWords = searchable ? toSearchWords(query) : []
  const hasSearch = searchWords.length > 0
  const matches = hasSearch
    ? skills.filter((skill) => {
        const text = foldSearchText(
          [skill.name, skill.description, skill.label].filter(Boolean).join('\n')
        )
        return searchWords.every((word) => includesComposedSearchText(text, word))
      })
    : skills
  const { visible, hiddenCount: hidden } = visibleWithOverflow(
    matches,
    all || hasSearch ? matches.length : SHOWN_SKILLS
  )
  const label = t('settings.bots.skills.searchList', 'Search skills')
  return (
    <div className="@container">
      {searchable ? (
        <div className="relative mb-2">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            density="compact"
            inset="leadingIcon"
            placeholder={label}
            aria-label={label}
            aria-controls={listId}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.stopPropagation()
                setQuery('')
              }
            }}
          />
        </div>
      ) : null}
      <ul
        id={listId}
        className="grid gap-x-4 gap-y-1 @sm:grid-cols-[fit-content(42%)_minmax(0,1fr)]"
      >
        {visible.map((skill) => (
          <li
            key={skill.id}
            className="col-span-full grid min-h-7 min-w-0 grid-cols-subgrid content-center items-baseline gap-y-0.5 py-1 text-xs wrap-anywhere"
          >
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 font-mono">{skill.name}</span>
              {skill.label ? <Badge variant="referenceLabel">{skill.label}</Badge> : null}
            </span>
            {skill.description ? (
              <span className="min-w-0 text-muted-foreground">{skill.description}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {visible.length === 0 && hasSearch ? (
        <p className="py-2 text-xs text-muted-foreground" role="status">
          {t('settings.bots.skills.noSkillsMatch', 'No matching skills')}
        </p>
      ) : null}
      {!hasSearch && skills.length > SHOWN_SKILLS ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mt-1"
          aria-expanded={all}
          aria-controls={listId}
          onClick={() => setAll(!all)}
        >
          {all
            ? t('settings.bots.skills.showLess', 'Show less')
            : t('settings.bots.skills.showMore', 'Show {{count}} more', { count: hidden })}
        </Button>
      ) : null}
    </div>
  )
}

/** The folder on the bot's host; only a folder on this computer opens here. */
export function FolderLine(props: {
  folder: string
  hostId: ExecutionHostId
  /** Not there yet, so there is nothing to open. */
  missing?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-3 flex items-center gap-2">
      <p className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
        {props.folder}
      </p>
      {props.hostId === LOCAL_EXECUTION_HOST_ID && !props.missing ? (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => void window.api.shell.openPath(props.folder, LOCAL_EXECUTION_HOST_ID)}
        >
          {t('settings.bots.skills.openFolder', 'Open folder')}
        </Button>
      ) : null}
      {props.children}
    </div>
  )
}

export function RemoveButton({ onRemove }: { onRemove: () => void }): React.JSX.Element {
  const t = useTranslate()
  const label = t('settings.bots.skills.remove', 'Remove')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={label} onClick={onRemove}>
          <Trash2 />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  )
}

/** Skills not read yet. A linked project can be removed meanwhile, since a failed read leaves this row up. */
export function ReadingRow(props: { name: string; onRemove?: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <PlainRow
      icon={<Folder className="size-4 text-muted-foreground" />}
      name={props.name}
      description={t('settings.bots.skills.reading', 'Reading its skills…')}
      trailing={
        <>
          <LoaderCircle className="size-4 animate-spin text-muted-foreground" />
          {props.onRemove ? <RemoveButton onRemove={props.onRemove} /> : null}
        </>
      }
    />
  )
}

/** Why Link a project lists nothing: the bot's host has no projects, or its list isn't here yet. */
export function NoHostProjects({ bot }: { bot: Bot }): React.JSX.Element {
  const shared = useSharedBotProjects(bot)
  return shared ? (
    <NoProjects
      loading={shared.state !== 'ready'}
      canRetry={shared.state === 'failed'}
      retrying={false}
      retry={shared.retry}
    />
  ) : (
    <NoOwnHostProjects bot={bot} />
  )
}

function NoOwnHostProjects({ bot }: { bot: BotOnHost }): React.JSX.Element {
  return <NoProjects {...useHostProjectsCatalog(botTarget(bot))} />
}

function NoProjects({
  loading,
  canRetry,
  retrying,
  retry
}: Pick<
  ReturnType<typeof useHostProjectsCatalog>,
  'loading' | 'canRetry' | 'retrying' | 'retry'
>): React.JSX.Element {
  const t = useTranslate()
  if (!loading) {
    return <>{t('settings.bots.skills.noProjects', 'No projects on this bot’s host yet.')}</>
  }
  if (!canRetry) {
    return <>{t('settings.bots.skills.loadingProjects', 'Loading projects…')}</>
  }
  return (
    <div className="flex flex-col items-center gap-2">
      {t('settings.bots.skills.projectsFailed', 'Couldn’t load this host’s projects.')}
      <Button
        variant="outline"
        size="xs"
        disabled={retrying}
        onClick={retry}
        onKeyDown={handlePaletteButtonKeyDown}
      >
        {t('settings.bots.retry', 'Retry')}
      </Button>
    </div>
  )
}

/** Why a linked project's skills are unknown on this host. */
export function unreadDescription(
  t: Translate,
  { distro, why }: NonNullable<BotSkillProjectView['unread']>
): string {
  switch (why) {
    case 'stopped':
      return t('repoBaseRefPicker.wslDistroStopped', "WSL distro '{{distro}}' is not running.", {
        distro
      })
    case 'unverifiable':
      return t(
        'auto.components.sidebar.RepoScanUnavailableIndicator.wslUnverifiableTitle',
        "Couldn't confirm WSL distro {{value0}} is running",
        { value0: distro }
      )
    case 'offlineDrive':
      return t('wslMove.offline.driveTitle', 'Offline: opened through {{distro}}', { distro })
    case 'offline':
      return t('wslMove.offline.title', 'Offline: opened from Windows in {{distro}}', { distro })
  }
}
