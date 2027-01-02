import React, { useContext, useMemo, useState } from 'react'
import { useUserManagedRepos } from '@/store/repos/user-managed-repos'
import { Folder, Info, Plus, Server } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { BotConnectorRowFrame } from '@/components/bots/connectors/BotConnectorRow'
import { searchRepos } from '@/lib/workspace/catalog/repo-search'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { namesLine } from '@/components/bots/settings-view/bot-settings-row-states'
import { SettingsControlsOffContext } from '@/components/bots/settings-view/BotSettingsRows'
import { botAgentLabel } from '@/components/bots/core/bot-presentation'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import { BOT_MAX_SKILL_PROJECTS, type Bot } from '#shared/bot-types'
import {
  BOT_AGENTS_LISTING_LINKED_SKILLS,
  type BotOwnSkillsView,
  type BotSkillProjectView
} from '#shared/bots/skills/bot-skill-projects'
import type { BotAgentSkillsFolder } from '#shared/bots/sharing/bot-package'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import { SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import {
  botSkillSourceNames,
  useBotHostRepos,
  useBotOwnSkills,
  useBotSkillProjects,
  type BotSkillRepo
} from './use-bot-skill-projects'
import {
  FolderLine,
  NoHostProjects,
  PlainRow,
  ReadingRow,
  RemoveButton,
  SkillList,
  skillCount,
  unreadDescription,
  type ListedSkill
} from './BotSkillRowParts'

/** The SSH host a project is on, by the name the owner gave it; null for any other host. */
function useSshHostLabel(repo: BotSkillRepo | undefined): string | null {
  const labels = useAppStoreKey('sshTargetLabels')
  const parsed = repo ? parseExecutionHostId(getRepoExecutionHostId(repo)) : null
  return parsed?.kind === 'ssh' ? (labels.get(parsed.targetId) ?? parsed.targetId) : null
}

function remoteDescription(bot: Bot, host: string | null): string {
  return host
    ? translate(
        'settings.bots.skills.remoteSsh',
        'On {{host}} over SSH. {{bot}} runs on this computer, so it can’t load these yet.',
        { host, bot: bot.name }
      )
    : translate(
        'settings.bots.skills.remote',
        'On another host. {{bot}} runs on this computer, so it can’t load these yet.',
        { bot: bot.name }
      )
}

function ProjectRow(props: {
  bot: Bot
  repo: BotSkillRepo | undefined
  name: string
  /** Linked by mistake: only another host has this project. */
  onOtherHost: boolean
  view: BotSkillProjectView | undefined
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { bot, name, view, onRemove } = props
  const host = useSshHostLabel(props.repo)
  const folderIcon = <Folder className="size-4 text-muted-foreground" />
  if (!view) {
    return <ReadingRow name={name} onRemove={onRemove} />
  }
  if (view.status !== 'local') {
    return (
      <PlainRow
        icon={<Server className="size-4 text-muted-foreground" />}
        name={props.onOtherHost ? name : view.name}
        description={
          view.status === 'remote'
            ? remoteDescription(bot, host)
            : props.onOtherHost
              ? t(
                  'settings.bots.skills.otherHost',
                  'On another host. {{bot}} can only load skills from projects on its own host.',
                  { bot: bot.name }
                )
              : t('settings.bots.skills.missing', 'This project is no longer in Orca.')
        }
        trailing={
          <>
            {view.status === 'remote' ? (
              <span className="text-xs whitespace-nowrap text-muted-foreground">
                {t('settings.bots.skills.notYet', 'Not available yet')}
              </span>
            ) : null}
            <RemoveButton onRemove={onRemove} />
          </>
        }
      />
    )
  }
  const { skillsDir, skills } = view
  if (!skillsDir || skills.length === 0) {
    return (
      <PlainRow
        icon={folderIcon}
        name={view.name}
        description={
          view.unread
            ? unreadDescription(t, view.unread)
            : t(
                'settings.bots.skills.none',
                'No skills in this project yet. Run your project’s setup to add its skills; they load in {{bot}}’s next chat.',
                { bot: bot.name }
              )
        }
        trailing={
          <>
            <span className="text-xs whitespace-nowrap text-muted-foreground">
              {view.unread ? t('settings.bots.skills.notYet', 'Not available yet') : skillCount(0)}
            </span>
            <RemoveButton onRemove={onRemove} />
          </>
        }
      />
    )
  }
  return (
    <BotConnectorRowFrame
      icon={folderIcon}
      name={view.name}
      description={skillCount(skills.length)}
      status={null}
      trailing={null}
    >
      <SkillList skills={skills.map((skill) => ({ ...skill, id: skill.name }))} />
      <FolderLine folder={skillsDir} hostId={bot.hostId}>
        <RemoveButton onRemove={onRemove} />
      </FolderLine>
    </BotConnectorRowFrame>
  )
}

/** Which agents load a skill, from the agent folders that reach it; no label when both do. */
function loadedByLabel(
  loadedBy: readonly BotAgentSkillsFolder[] | undefined,
  t: ReturnType<typeof useTranslate>
): string | undefined {
  // Unknown (a host that doesn't say), or both: no label.
  if (!loadedBy || (loadedBy.includes('claude') && loadedBy.includes('agents'))) {
    return undefined
  }
  if (loadedBy.length === 0) {
    return t('settings.bots.skills.notLoaded', 'No agent loads it')
  }
  return loadedBy.includes('claude')
    ? t('settings.bots.skills.claudeOnly', 'Claude only')
    : t('settings.bots.skills.notClaude', 'Not for Claude')
}

/** The bot's own skills: skills/ in its home, which every agent loads, then any only one agent's folder holds. */
function OwnSkillsRow({
  bot,
  own
}: {
  bot: Bot
  own: BotOwnSkillsView | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const name = t('settings.bots.skills.own', '{{bot}}’s own skills', { bot: bot.name })
  const folderIcon = <Folder className="size-4 text-muted-foreground" />
  if (!own) {
    return <ReadingRow name={name} />
  }
  const skills: ListedSkill[] = [
    ...own.skills.map((skill) => ({
      ...skill,
      id: skill.folder,
      label: loadedByLabel(skill.loadedBy, t)
    })),
    ...own.agentOnly.map((skill) => ({
      ...skill,
      id: skill.folder,
      label: loadedByLabel(skill.loadedBy, t)
    }))
  ]
  return (
    <BotConnectorRowFrame
      icon={folderIcon}
      name={name}
      description={
        skills.length > 0
          ? skillCount(skills.length)
          : t('settings.bots.skills.ownNone', 'No skills of its own yet.')
      }
      status={null}
      trailing={null}
    >
      {skills.length > 0 ? <SkillList skills={skills} /> : null}
      <FolderLine
        folder={own.skillsDir}
        hostId={bot.hostId}
        missing={own.skillsDirMissing === true}
      />
    </BotConnectorRowFrame>
  )
}

function pickerDetail(view: BotSkillProjectView | undefined): string {
  if (!view) {
    return ''
  }
  if (view.status === 'remote' || view.unread) {
    return translate('settings.bots.skills.notYet', 'Not available yet')
  }
  return view.skills.length > 0
    ? skillCount(view.skills.length)
    : translate('settings.bots.skills.noneShort', 'No skills')
}

function LinkProjectRow(props: {
  bot: Bot
  repos: readonly BotSkillRepo[]
  linked: readonly string[]
  onChange: (next: string[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const controlsOff = useContext(SettingsControlsOffContext)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const views = useBotSkillProjects(
    props.bot,
    props.repos.map((repo) => repo.id),
    open
  )
  const shown = useMemo(() => searchRepos(props.repos, query), [props.repos, query])
  const toggle = (repoId: string): void => {
    if (controlsOff) {
      return
    }
    props.onChange(
      props.linked.includes(repoId)
        ? props.linked.filter((id) => id !== repoId)
        : [...props.linked, repoId].slice(0, BOT_MAX_SKILL_PROJECTS)
    )
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        setQuery('')
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors outline-none hover:bg-accent/40 focus-visible:bg-accent/40"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-dashed border-muted-foreground/50 text-muted-foreground">
            <Plus className="size-4" />
          </span>
          <span className="text-sm font-medium">
            {t('settings.bots.skills.link', 'Link a project')}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(360px,calc(100vw-1rem))]">
        <Command shouldFilter={false}>
          <CommandInput
            autoFocus
            placeholder={t('settings.bots.skills.search', 'Search projects')}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            <CommandEmpty>
              {props.repos.length > 0 ? (
                t('settings.bots.skills.noMatch', 'No projects match your search.')
              ) : (
                <NoHostProjects bot={props.bot} />
              )}
            </CommandEmpty>
            {shown.map((repo) => {
              const view = views?.get(repo.id)
              const remote = view?.status === 'remote'
              const linked = props.linked.includes(repo.id)
              return (
                <CommandItem
                  key={repo.id}
                  value={repo.id}
                  // A linked project on another host can still be unlinked.
                  disabled={remote && !linked}
                  onSelect={() => toggle(repo.id)}
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <Checkbox checked={linked} tabIndex={-1} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{repo.displayName}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {views ? pickerDetail(view) : null}
                    </span>
                  </span>
                </CommandItem>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** Settings › Bots › this bot › Skills: its own skills, then projects whose skills it loads when a chat starts. */
export function BotSkillsSection({
  bot,
  onChange
}: {
  bot: Bot
  onChange: (skillProjects: string[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const { revision, statuses } = useHostAgentCatalogRevision(bot.hostId)
  const allRepos = useUserManagedRepos()
  const repos = useBotHostRepos(bot)
  const linked = bot.skillProjects ?? []
  const views = useBotSkillProjects(bot, linked)
  const own = useBotOwnSkills(bot)
  const agent = recomputeOn([revision, statuses], () =>
    botAgentLabel(bot.agent, bot.hostId, statuses)
  )
  const listsSkills =
    BOT_AGENTS_LISTING_LINKED_SKILLS.includes(bot.agent) &&
    linked.some((id) => (views?.get(id)?.skills.length ?? 0) > 0)
  const title = t('settings.bots.skills.title', 'Skills')
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={title}
        description={namesLine(
          botSkillSourceNames(
            own,
            linked.flatMap((id) => repos.find((repo) => repo.id === id)?.displayName ?? [])
          ),
          intlLocale
        )}
      />
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card wrap-anywhere shadow-xs">
        {listsSkills ? (
          <p className="flex gap-2 px-4 py-3 text-xs wrap-anywhere text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              <span className="font-medium text-foreground">
                {t(
                  'settings.bots.skills.listedTitle',
                  '{{agent}} can’t load these skills directly.',
                  { agent }
                )}
              </span>{' '}
              {t(
                'settings.bots.skills.listedBody',
                '{{bot}} gets a list of them in its instructions and reads one when it fits. They won’t appear in its / menu.',
                { bot: bot.name }
              )}
            </span>
          </p>
        ) : null}
        <SettingsGroupScrollRows
          rowCount={(own === null ? 0 : 1) + linked.length}
          label={title}
          inset
          rowsClassName="divide-y divide-border"
        >
          {own === null ? null : <OwnSkillsRow bot={bot} own={own} />}
          {linked.map((repoId) => {
            const onHost = repos.find((repo) => repo.id === repoId)
            const repo = onHost ?? allRepos.find((entry) => entry.id === repoId)
            return (
              <ProjectRow
                key={repoId}
                bot={bot}
                repo={repo}
                name={repo?.displayName ?? repoId}
                onOtherHost={!onHost && repo !== undefined}
                view={views?.get(repoId)}
                onRemove={() => onChange(linked.filter((id) => id !== repoId))}
              />
            )
          })}
        </SettingsGroupScrollRows>
        <LinkProjectRow bot={bot} repos={repos} linked={linked} onChange={onChange} />
      </div>
    </section>
  )
}
