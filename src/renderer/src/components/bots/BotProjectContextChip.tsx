import { useMemo, useState } from 'react'
import {
  FileText,
  FolderGit2,
  KeyRound,
  Plug,
  Settings,
  SlidersHorizontal,
  Sparkles
} from 'lucide-react'
import type { Bot } from '../../../../shared/bot-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { openManageProjectsSettings } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { BotPanelSection } from './BotPanelSection'
import { BotProjectMark } from './BotProjectPicker'
import {
  botProjectRepoLabels,
  botProjectRepoMachine,
  countBotProjectRepos
} from './bot-project-repos'

const NO_REPOS: readonly Repo[] = []

type BotProjectContextChipProps = {
  bot: Bot
  readOnly?: boolean
  onOpenBotSettings?: () => void
}

/** Quiet Project section row in the Bot panel showing the bound Project and opening a context popover. */
export function BotProjectContextChip({
  bot,
  readOnly,
  onOpenBotSettings
}: BotProjectContextChipProps): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const projects = useAppStoreKey('projects')
  const repos = useAppStoreKey('repos')
  const projectHostSetups = useAppStoreKey('projectHostSetups')

  const project = bot.projectId
    ? (projects.find((entry) => entry.id === bot.projectId) ?? null)
    : null

  const contextSummary = useMemo(() => {
    if (!project) {
      return null
    }
    const repoIds = new Set<string>(project.sourceRepoIds)
    for (const member of project.members ?? []) {
      if (member.repoId) {
        repoIds.add(member.repoId)
      }
    }
    for (const setup of projectHostSetups) {
      if (setup.projectId === project.id) {
        repoIds.add(setup.repoId)
      }
    }
    const matchedRepos = repos.filter((repo) => repoIds.has(repo.id))
    const envKeys = Object.keys(project.config?.envVars ?? {})
    const declaredSecrets = project.config?.secretDeclarations ?? []
    const grantSet = new Set(bot.projectSecretGrants ?? [])
    const grantedCount = declaredSecrets.filter((decl) => grantSet.has(decl.name)).length
    const instructionsPath = project.config?.instructionsPath?.trim() || null
    return {
      matchedRepos,
      primaryRepoId: matchedRepos[0]?.id ?? project.sourceRepoIds[0] ?? null,
      envKeys,
      declaredSecretsCount: declaredSecrets.length,
      grantedCount,
      instructionsPath
    }
  }, [bot.projectSecretGrants, project, projectHostSetups, repos])

  const matchedRepos = contextSummary?.matchedRepos ?? NO_REPOS
  const machineLabels = useAppStoreFields(
    EXECUTION_HOST_LABEL_FIELDS,
    useShallow((state) =>
      matchedRepos.map((repo) => {
        const { hostId, sshEnvironmentId } = botProjectRepoMachine(repo)
        const label = selectExecutionHostDisplayLabel(state, hostId, { sshEnvironmentId, t })
        return sshEnvironmentId
          ? t(
              'auto.components.settings.RepositoryPane.nestedHostLabel',
              '{{value0}} via {{value1}}',
              {
                value0: label,
                value1: selectExecutionHostDisplayLabel(state, getRepoExecutionHostId(repo), { t })
              }
            )
          : label
      })
    )
  )

  if (!project || !contextSummary) {
    return null
  }

  const members = project.members ?? []
  const hasMembers = members.length > 0
  const memberItems = hasMembers
    ? members.map((member) => ({ key: member.id, label: member.displayName }))
    : botProjectRepoLabels(matchedRepos, machineLabels)
  const { repoCount, machineCount } = hasMembers
    ? { repoCount: members.length, machineCount: 1 }
    : countBotProjectRepos(matchedRepos)
  const countLabel =
    machineCount > 1
      ? t('bots.panel.projectRepoMachineCount', '{{count}} repos on {{machines}} machines', {
          count: repoCount,
          machines: machineCount,
          defaultValue_one: '{{count}} repo on {{machines}} machines'
        })
      : repoCount > 1
        ? t('bots.panel.projectRepoCount', '{{count}} repos', { count: repoCount })
        : null
  const shownMembers = memberItems.slice(0, 4)
  const extraMembers = memberItems.length - shownMembers.length
  const shownEnvKeys = contextSummary.envKeys.slice(0, 5)
  const extraEnvKeys = contextSummary.envKeys.length - shownEnvKeys.length

  return (
    <BotPanelSection title={t('bots.panel.projectSection', 'Project')}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-accent"
          >
            <span className="flex h-5 w-4 shrink-0 items-center justify-center">
              <BotProjectMark project={project} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] leading-5 text-foreground">
              {project.displayName}
            </span>
            {countLabel ? (
              <span className="shrink-0 whitespace-nowrap text-xs leading-5 tabular-nums text-muted-foreground">
                {countLabel}
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" tone="panel" className="w-72">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
            <BotProjectMark project={project} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-semibold text-foreground">
                {project.displayName}
              </div>
              <div className="text-2xs text-muted-foreground">
                {t('bots.panel.linkedProjectSubtitle', 'Linked project context')}
              </div>
            </div>
          </div>
          <div className="space-y-2.5 px-3 py-2.5 text-xs">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
                <FolderGit2 className="size-3 shrink-0" />
                <span>{t('bots.panel.contextRepos', 'Repositories')}</span>
              </div>
              {shownMembers.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {shownMembers.map((member) => (
                    <span
                      key={member.key}
                      className="max-w-full truncate rounded bg-muted px-1.5 py-0.5 text-2xs text-foreground"
                    >
                      {member.label}
                    </span>
                  ))}
                  {extraMembers > 0 ? (
                    <span className="rounded bg-muted/60 px-1.5 py-0.5 text-2xs text-muted-foreground">
                      +{extraMembers}
                    </span>
                  ) : null}
                </div>
              ) : (
                <div className="text-2xs text-muted-foreground">
                  {t('bots.panel.contextNoRepos', 'Standalone project (no repos yet)')}
                </div>
              )}
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-2xs font-medium text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <SlidersHorizontal className="size-3 shrink-0" />
                  <span>{t('bots.panel.contextEnvVars', 'Environment variables')}</span>
                </span>
                <span className="text-foreground">
                  {contextSummary.envKeys.length > 0
                    ? t('bots.panel.contextEnvCount', '{{count}} inherited', {
                        count: contextSummary.envKeys.length
                      })
                    : t('bots.panel.contextNone', 'None')}
                </span>
              </div>
              {shownEnvKeys.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {shownEnvKeys.map((key) => (
                    <span
                      key={key}
                      className="rounded bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground"
                    >
                      {key}
                    </span>
                  ))}
                  {extraEnvKeys > 0 ? (
                    <span className="rounded bg-muted/60 px-1.5 py-0.5 text-2xs text-muted-foreground">
                      +{extraEnvKeys}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-2 text-2xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                <KeyRound className="size-3 shrink-0" />
                <span>{t('bots.panel.contextSecrets', 'Project secrets')}</span>
              </span>
              <span className="text-foreground">
                {contextSummary.declaredSecretsCount > 0
                  ? t('bots.panel.contextSecretsGranted', '{{granted}} of {{total}} granted', {
                      granted: contextSummary.grantedCount,
                      total: contextSummary.declaredSecretsCount
                    })
                  : t('bots.panel.contextNone', 'None')}
              </span>
            </div>

            {matchedRepos.length > 0 ? (
              <div className="flex items-center justify-between gap-2 text-2xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                  <Sparkles className="size-3 shrink-0" />
                  <span>{t('bots.panel.contextSkills', 'Project skills')}</span>
                </span>
                <span className="text-foreground">
                  {t('bots.panel.contextSkillsLinked', 'Linked')}
                </span>
              </div>
            ) : null}

            {contextSummary.instructionsPath ? (
              <div className="flex items-center justify-between gap-2 text-2xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                  <FileText className="size-3 shrink-0" />
                  <span>{t('bots.panel.contextInstructions', 'Instructions')}</span>
                </span>
                <span className="truncate font-mono text-foreground">
                  {contextSummary.instructionsPath}
                </span>
              </div>
            ) : null}

            {bot.hostMcpServers ? (
              <div className="flex items-center justify-between gap-2 text-2xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                  <Plug className="size-3 shrink-0" />
                  <span>{t('bots.panel.contextMcp', 'Project MCP servers')}</span>
                </span>
                <span className="text-foreground">{t('bots.panel.contextEnabled', 'Enabled')}</span>
              </div>
            ) : null}
          </div>

          {!readOnly ? (
            <div className="border-t border-border p-1">
              {onOpenBotSettings ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    onOpenBotSettings()
                  }}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <Settings className="size-3.5 shrink-0" />
                  <span>{t('bots.panel.manageInBotSettings', 'Manage in Bot Settings')}</span>
                </button>
              ) : null}
              {contextSummary.primaryRepoId ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    openManageProjectsSettings(contextSummary.primaryRepoId)
                  }}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <FolderGit2 className="size-3.5 shrink-0" />
                  <span>{t('bots.panel.openProjectSettings', 'Open Project Settings')}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
    </BotPanelSection>
  )
}
