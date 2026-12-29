import { useMemo, useRef, useState } from 'react'
import { Check, FolderKanban, KeyRound, Plus, X } from 'lucide-react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { getProjectHostIds } from '#shared/project/catalog/project-compatibility-host-merge'
import { BOT_MAX_BOUND_PROJECTS, botProjectIds, type Bot } from '#shared/bot-types'
import { BOTS_MULTI_PROJECT_BINDING_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotUpdateParams } from '#shared/rpc-contract/bots-params'
import { composeQuickOpenText } from '#shared/quick-open/quick-open-path-search'
import { useBotHostHas } from '@/lib/bot-host-status'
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
import {
  botProjectBindingRows,
  botProjectDeclaredSecrets,
  toggleBotProjectBinding
} from './bot-project-binding-model'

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
  const multiSupported = useBotHostHas(bot.hostId, BOTS_MULTI_PROJECT_BINDING_RUNTIME_CAPABILITY)
  const [open, setOpen] = useState(false)
  const [pendingIds, setPendingIds] = useState<string[] | null>(null)
  const pendingSeq = useRef(0)
  const boundIds = pendingIds ?? botProjectIds(bot)
  const boundKey = boundIds.join('\0')
  const boundRows = botProjectBindingRows(boundIds, projects)
  const boundProjects = boundRows.flatMap((row) => (row.kind === 'project' ? [row.project] : []))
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
  const declaredSecrets = botProjectDeclaredSecrets(boundProjects)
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
    const nextIds = toggleBotProjectBinding(boundIds, projectId, multiSupported)
    if (
      nextIds.length === boundIds.length &&
      nextIds.every((id, index) => id === boundIds[index])
    ) {
      return
    }
    applyProjectIds(nextIds)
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
                          disabled={
                            !selected && multiSupported && boundIds.length >= BOT_MAX_BOUND_PROJECTS
                          }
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
      {boundRows.map((row) => (
        <SettingsInsetRow
          key={row.id}
          icon={
            row.kind === 'project' ? <BotProjectMark project={row.project} /> : <FolderKanban />
          }
          title={row.kind === 'project' ? row.project.displayName : row.id}
          detail={
            row.kind === 'project'
              ? undefined
              : t('settings.bots.skills.missing', 'This project is no longer in Orca.')
          }
          wrapEnd="button"
          end={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('bots.new.removeProject', 'Remove project')}
              title={t('bots.new.removeProject', 'Remove project')}
              onClick={() => applyProjectIds(boundIds.filter((id) => id !== row.id))}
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
