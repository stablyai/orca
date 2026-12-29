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
import { botProjectIds, isPrimaryBoundProject, type Bot } from '#shared/bot-types'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { openManageProjectsSettings } from '@/components/new-workspace/type-ahead/manage-settings-navigation'
import { BotPanelSection } from '../panel/BotPanelSection'
import { BotProjectMark } from './BotProjectPicker'

type BotProjectContextChipProps = {
  bot: Bot
  readOnly?: boolean
  onOpenBotSettings?: () => void
}

function summarizeProject(
  project: Project,
  repos: readonly Repo[],
  projectHostSetups: readonly ProjectHostSetup[],
  granted: ReadonlySet<string>
) {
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
  // One repo checked out on several machines is still one repo.
  const repoNames = new Map<string, string>()
  for (const repo of matchedRepos) {
    const key = getProjectIdentityKey(repo)
    if (!repoNames.has(key)) {
      repoNames.set(key, repo.displayName)
    }
  }
  const memberItems =
    project.members && project.members.length > 0
      ? project.members.map((member) => ({ key: member.id, label: member.displayName }))
      : Array.from(repoNames, ([key, label]) => ({ key, label }))
  const envKeys = Object.keys(project.config?.envVars ?? {})
  const declaredSecrets = project.config?.secretDeclarations ?? []
  const grantedCount = declaredSecrets.filter((decl) => granted.has(decl.name)).length
  const instructionsPath = project.config?.instructionsPath?.trim() || null
  return {
    memberItems,
    repoCount: matchedRepos.length,
    primaryRepoId: matchedRepos[0]?.id ?? project.sourceRepoIds[0] ?? null,
    envKeys,
    declaredSecretsCount: declaredSecrets.length,
    grantedCount,
    instructionsPath
  }
}

/** Quiet Project section row in the Bot panel showing the bound Projects and opening a context popover. */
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

  const entries = useMemo(() => {
    const granted = new Set(bot.projectSecretGrants ?? [])
    return botProjectIds(bot)
      .map((id) => projects.find((entry) => entry.id === id))
      .filter((project): project is Project => project !== undefined)
      .map((project) => ({
        project,
        summary: summarizeProject(project, repos, projectHostSetups, granted)
      }))
  }, [bot, projectHostSetups, projects, repos])

  if (entries.length === 0) {
    return null
  }
  const primary = entries[0]

  return (
    <BotPanelSection title={t('bots.panel.projectSection', 'Project')}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-sm px-2 py-1 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-accent"
          >
            <span className="flex h-5 w-4 shrink-0 items-center justify-center">
              <BotProjectMark project={primary.project} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] leading-5 text-foreground">
              {primary.project.displayName}
            </span>
            {entries.length > 1 ? (
              <span className="shrink-0 whitespace-nowrap text-xs leading-5 tabular-nums text-muted-foreground">
                {t('bots.panel.moreProjects', '+{{count}}', { count: entries.length - 1 })}
              </span>
            ) : primary.summary.memberItems.length > 1 ? (
              <span className="shrink-0 whitespace-nowrap text-xs leading-5 tabular-nums text-muted-foreground">
                {t('bots.panel.projectRepoCount', '{{count}} repos', {
                  count: primary.summary.memberItems.length
                })}
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" tone="panel" wheelScroll className="w-72">
          <div className="popover-scroll-content scrollbar-sleek max-h-(--radix-popover-content-available-height) overflow-y-auto">
            {entries.map(({ project, summary }) => {
              const shownMembers = summary.memberItems.slice(0, 4)
              const extraMembers = summary.memberItems.length - shownMembers.length
              const shownEnvKeys = summary.envKeys.slice(0, 5)
              const extraEnvKeys = summary.envKeys.length - shownEnvKeys.length
              return (
                <div key={project.id} className="border-b border-border last:border-b-0">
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
                          {summary.envKeys.length > 0
                            ? t('bots.panel.contextEnvCount', '{{count}} inherited', {
                                count: summary.envKeys.length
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
                        {summary.declaredSecretsCount > 0
                          ? t(
                              'bots.panel.contextSecretsGranted',
                              '{{granted}} of {{total}} granted',
                              {
                                granted: summary.grantedCount,
                                total: summary.declaredSecretsCount
                              }
                            )
                          : t('bots.panel.contextNone', 'None')}
                      </span>
                    </div>

                    {summary.repoCount > 0 ? (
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

                    {summary.instructionsPath ? (
                      <div className="flex items-center justify-between gap-2 text-2xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                          <FileText className="size-3 shrink-0" />
                          <span>{t('bots.panel.contextInstructions', 'Instructions')}</span>
                        </span>
                        <span className="truncate font-mono text-foreground">
                          {summary.instructionsPath}
                        </span>
                      </div>
                    ) : null}

                    {isPrimaryBoundProject(bot, project.id) && bot.hostMcpServers ? (
                      <div className="flex items-center justify-between gap-2 text-2xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                          <Plug className="size-3 shrink-0" />
                          <span>{t('bots.panel.contextMcp', 'Project MCP servers')}</span>
                        </span>
                        <span className="text-foreground">
                          {t('bots.panel.contextEnabled', 'Enabled')}
                        </span>
                      </div>
                    ) : null}
                  </div>
                </div>
              )
            })}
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
              {primary.summary.primaryRepoId ? (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    openManageProjectsSettings(primary.summary.primaryRepoId)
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
