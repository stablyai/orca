import { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import type { Bot } from '#shared/bot-types'
import {
  createRepoRowExecutionHostLookup,
  resolveWorktreeExecutionHost
} from '#shared/execution-host/worktree-execution-host-resolution'
import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotHostLabels } from '../hosts/use-bot-host-label'
import { useBotWorkerWorkspaces } from '../work/use-bot-worker-statuses'
import { SETTINGS_INSET_ROW_RULES, SettingsInsetGroup, SettingsInsetRow } from './BotSettingsRows'

export function BotWorkspacesSettingsGroup({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsInsetGroup>
      <Collapsible>
        <CollapsibleTrigger variant="full-bleed-row">
          <span className="flex items-center gap-2.5 px-3">
            <ChevronRight
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
            />
            {t('bots.settingsView.workspaces', 'Workspaces')}
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className={cn('border-t border-border', SETTINGS_INSET_ROW_RULES)}>
            <BotWorkspaceRows bot={bot} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </SettingsInsetGroup>
  )
}

function BotWorkspaceRows({ bot }: { bot: Bot }): React.JSX.Element {
  const t = useTranslate()
  const home = useMemo(
    () => ({ id: bot.folderWorkspaceId, executionHostId: bot.hostId }),
    [bot.folderWorkspaceId, bot.hostId]
  )
  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(bot, home)
  const repos = useAppStoreKey('repos')
  const projects = useAppStoreKey('projects')
  const projectGroups = useAppStoreKey('projectGroups')
  const rows = useMemo(() => {
    const repoLookup = createRepoRowExecutionHostLookup(repos)
    const projectNames = new Map(projects.map((project) => [project.id, project.displayName]))
    const seen = new Set<string>()
    return [childWorktrees, ...lineageChildrenByParentIdentity.values()].flatMap((workspaces) =>
      workspaces.flatMap((workspace) => {
        const owner = resolveWorktreeExecutionHost(repoLookup, workspace)
        if (owner.kind !== 'resolved') {
          return []
        }
        const key = composeWorktreeHostIdentity(owner.hostId, workspace.id)
        if (seen.has(key)) {
          return []
        }
        seen.add(key)
        const groupId = projectGroupIdFromRepoId(workspace.repoId)
        const projectName =
          (workspace.projectId && projectNames.get(workspace.projectId)) ||
          (groupId && findIndexedProjectGroupOwner(projectGroups, groupId, owner.hostId)?.name) ||
          owner.owner?.displayName
        return [
          {
            key,
            workspaceId: workspace.id,
            hostId: owner.hostId,
            name: workspace.displayName,
            projectName
          }
        ]
      })
    )
  }, [childWorktrees, lineageChildrenByParentIdentity, repos, projects, projectGroups])
  const hostLabels = useBotHostLabels(rows.map(({ hostId }) => hostId))
  if (rows.length === 0) {
    return (
      <p className="px-3 py-2 text-xs text-muted-foreground">
        {t('bots.settingsView.noWorkspaces', 'No workspaces to show.')}
      </p>
    )
  }
  return (
    <>
      {rows.map(({ key, workspaceId, hostId, name, projectName }) => (
        <SettingsInsetRow
          key={key}
          title={name}
          detail={[projectName, hostLabels.get(hostId)].filter(Boolean).join(' · ')}
          wrapDetail
          onOpen={() =>
            void activateWorktreeFromSidebar(workspaceId, hostId, { revealInSidebar: false })
          }
        />
      ))}
    </>
  )
}
