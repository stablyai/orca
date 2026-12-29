import { useMemo, useRef, useState } from 'react'
import { Check, FolderKanban, KeyRound, Plus, X } from 'lucide-react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import { BOT_MAX_BOUND_PROJECTS, botProjectIds, type Bot } from '#shared/bot-types'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { composeQuickOpenText } from '#shared/quick-open/quick-open-path-search'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Switch } from '@/components/ui/switch'
import { BotProjectMark } from '../workspaces/BotProjectPicker'
import { SettingsInsetRow } from './BotSettingsRows'

type BotProjectBindingGroupProps = {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
}

export function BotProjectBindingGroup({
  bot,
  update
}: BotProjectBindingGroupProps): React.JSX.Element {
  const t = useTranslate()
  const projects = useAppStoreKey('projects')
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const repos = useAppStoreKey('repos')
  const [open, setOpen] = useState(false)
  const [pendingIds, setPendingIds] = useState<string[] | null>(null)
  const pendingSeq = useRef(0)
  const boundIds = pendingIds ?? botProjectIds(bot)
  const boundKey = boundIds.join('\0')
  const boundProjects = boundIds
    .map((id) => projects.find((entry) => entry.id === id))
    .filter((project): project is (typeof projects)[number] => project !== undefined)
  const availableProjects = useMemo(() => {
    const bound = new Set(boundKey ? boundKey.split('\0') : [])
    return projects
      .filter((project) => {
        if (bound.has(project.id)) {
          return true
        }
        const hostIds = getProjectHostIds(project, projectHostSetups, repos)
        // This computer's Orca also stores the projects on its SSH hosts.
        return (
          hostIds.has(bot.hostId) ||
          (bot.hostId === LOCAL_EXECUTION_HOST_ID &&
            [...hostIds].some((hostId) => parseExecutionHostId(hostId)?.kind === 'ssh'))
        )
      })
      .sort((left, right) => left.displayName.localeCompare(right.displayName))
  }, [bot.hostId, boundKey, projectHostSetups, projects, repos])
  const declaredSecrets = new Map<string, { name: string; description?: string }>()
  for (const project of boundProjects) {
    for (const decl of project.config?.secretDeclarations ?? []) {
      if (!declaredSecrets.has(decl.name)) {
        declaredSecrets.set(decl.name, decl)
      }
    }
  }
  const grantedSet = new Set(bot.projectSecretGrants ?? [])

  const applyProjectIds = (nextIds: string[]): void => {
    const seq = ++pendingSeq.current
    setPendingIds(nextIds)
    const done = (): void => {
      if (pendingSeq.current === seq) {
        setPendingIds(null)
      }
    }
    // Older hosts know projectId only; a single Project or none stays compatible with them.
    const request =
      nextIds.length <= 1
        ? update({ projectId: nextIds[0] ?? null, projectSecretGrants: [] })
        : update({ projectIds: nextIds, projectSecretGrants: [] })
    void request.then(done, done)
  }

  const toggleProject = (projectId: string): void => {
    if (boundIds.includes(projectId)) {
      applyProjectIds(boundIds.filter((id) => id !== projectId))
      return
    }
    if (boundIds.length >= BOT_MAX_BOUND_PROJECTS) {
      return
    }
    applyProjectIds([...boundIds, projectId])
  }

  const handleToggleSecretGrant = (name: string): void => {
    const next = grantedSet.has(name)
      ? [...grantedSet].filter((entry) => entry !== name)
      : [...grantedSet, name]
    void update({ projectSecretGrants: next })
  }

  return (
    <>
      <SettingsInsetRow
        icon={<FolderKanban />}
        title={t('bots.settingsView.project', 'Project')}
        detail={
          boundProjects.length === 0
            ? t('bots.settingsView.standaloneBot', 'None (standalone)')
            : undefined
        }
        wrapEnd="select"
        end={
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="xs">
                <Plus className="size-3.5" />
                <span>
                  {boundProjects.length === 0
                    ? t('bots.new.linkProject', 'Link to a project')
                    : t('bots.new.addProject', 'Add project…')}
                </span>
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              tone="panel"
              wheelScroll
              className="flex max-h-(--radix-popover-content-available-height) w-72 max-w-(--radix-popover-content-available-width) flex-col"
            >
              <Command>
                <CommandInput
                  variant="picker"
                  placeholder={t('bots.new.searchProjects', 'Search projects…')}
                />
                <CommandList className="max-h-52">
                  <CommandEmpty>
                    {t('bots.new.noProjectsMatch', 'No matching projects')}
                  </CommandEmpty>
                  <CommandGroup>
                    <CommandItem
                      value="__standalone__"
                      onSelect={() => {
                        applyProjectIds([])
                        setOpen(false)
                      }}
                    >
                      <span className="flex-1 truncate text-muted-foreground">
                        {t('bots.new.projectStandalone', 'None (standalone)')}
                      </span>
                      {boundIds.length === 0 ? (
                        <Check className="size-3.5 text-foreground" />
                      ) : null}
                    </CommandItem>
                    {availableProjects.map((project) => {
                      const selected = boundIds.includes(project.id)
                      // macOS may store the name as NFD; the composed keyword lets typed (NFC) accents match.
                      const composedName = composeQuickOpenText(project.displayName)
                      return (
                        <CommandItem
                          key={project.id}
                          value={`${project.displayName} ${project.id}`}
                          keywords={
                            composedName === project.displayName ? undefined : [composedName]
                          }
                          disabled={!selected && boundIds.length >= BOT_MAX_BOUND_PROJECTS}
                          onSelect={() => toggleProject(project.id)}
                        >
                          <BotProjectMark project={project} />
                          <span className="flex-1 truncate">{project.displayName}</span>
                          {selected ? (
                            <Check className="size-3.5 shrink-0 text-foreground" />
                          ) : null}
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        }
      />
      {boundProjects.map((project) => (
        <SettingsInsetRow
          key={project.id}
          icon={<BotProjectMark project={project} />}
          title={project.displayName}
          wrapEnd="button"
          end={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('bots.new.removeProject', 'Remove project')}
              title={t('bots.new.removeProject', 'Remove project')}
              onClick={() => applyProjectIds(boundIds.filter((id) => id !== project.id))}
            >
              <X />
            </Button>
          }
        />
      ))}
      {[...declaredSecrets.values()].map((decl) => (
        <SettingsInsetRow
          key={decl.name}
          icon={<KeyRound />}
          title={decl.name}
          detail={
            decl.description ??
            t(
              'bots.settingsView.secretGrantDetail',
              'Allow this bot to use this project secret during owner-approved runs.'
            )
          }
          end={
            <Switch
              size="compact"
              checked={grantedSet.has(decl.name)}
              aria-label={decl.name}
              onCheckedChange={() => handleToggleSecretGrant(decl.name)}
            />
          }
        />
      ))}
    </>
  )
}
