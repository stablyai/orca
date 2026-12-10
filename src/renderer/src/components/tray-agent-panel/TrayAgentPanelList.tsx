import { useState } from 'react'
import { ChevronDown, Circle, Folder, GitBranch } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { agentTypeToIconAgent } from '../../../../shared/agent-status/presentation/agent-type-icon-agent'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type {
  TrayAgentPanelAgent,
  TrayAgentPanelLane,
  TrayAgentPanelProject,
  TrayAgentPanelSnapshot,
  TrayAgentPanelWorktree
} from '../../../../shared/tray-agent-panel/tray-agent-panel-snapshot'
import { TrayAgentPanelLaneCounts } from './TrayAgentPanelLaneCounts'
import { formatTrayAgentElapsed } from './tray-agent-panel-elapsed'

const DOT_CLASS: Record<TrayAgentPanelLane, string> = {
  attention: 'bg-destructive',
  working: 'bg-foreground',
  done: 'bg-status-success'
}
// Terminal agents without a TUI launcher entry fall back to their id.
const AGENT_DISPLAY_NAMES: ReadonlyMap<string, string> = new Map(
  Object.entries(TUI_AGENT_DISPLAY_NAMES)
)
// Elapsed labels change by the minute.
const ELAPSED_TICK_MS = 30_000
// Keyboard focus needs more than the faint hover tint; --ring is under 3:1 on the light surface, so the
// ring uses foreground at 60%, which clears 3:1 in both themes with and without reduced effects.
const ROW_CLASS =
  'tray-panel-row flex w-full rounded-md text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/60'

function AgentDetail({ agent }: { agent: TrayAgentPanelAgent }): React.JSX.Element {
  const t = useTranslate()
  const { detail } = agent
  if (detail.kind === 'needs-input') {
    return <span className="text-destructive">{t('trayPanel.needsInput', 'Needs input')}</span>
  }
  if (detail.kind === 'finished') {
    return (
      <>
        {detail.interrupted
          ? t('trayPanel.interrupted', 'Interrupted')
          : t('trayPanel.finished', 'Finished')}
      </>
    )
  }
  if (detail.kind === 'tool') {
    return (
      <>
        {detail.toolName}
        {detail.target ? <span className="ml-1 font-mono">{detail.target}</span> : null}
      </>
    )
  }
  return <>{t('trayPanel.working', 'Working')}</>
}

function AgentRow({
  agent,
  worktree,
  indented,
  now
}: {
  agent: TrayAgentPanelAgent
  worktree: TrayAgentPanelWorktree
  indented: boolean
  now: number
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const iconAgent = agentTypeToIconAgent(agent.agentType)
  const agentName = iconAgent ? (AGENT_DISPLAY_NAMES.get(iconAgent) ?? iconAgent) : null
  const title = agent.title || agentName || 'Agent'
  const open = (): void => {
    const { repoId, worktreeId, hostId } = worktree
    void (agent.tabId
      ? window.api.trayPanel.revealAgent({
          repoId,
          worktreeId,
          hostId,
          tabId: agent.tabId,
          leafId: agent.leafId
        })
      : window.api.trayPanel.openWorktree({ repoId, worktreeId, hostId }))
  }
  return (
    <button
      type="button"
      data-tray-nav=""
      onClick={open}
      className={`${ROW_CLASS} items-start gap-2 py-1.5 pr-2 ${indented ? 'pl-11' : 'pl-[26px]'}`}
    >
      <span
        aria-hidden="true"
        className={`mt-1.5 size-1.5 shrink-0 rounded-full ${DOT_CLASS[agent.lane]}`}
      />
      <span
        aria-hidden="true"
        className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center"
      >
        <AgentIcon agent={iconAgent} size={13} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[13px] leading-[18px] text-foreground">{title}</span>
        <span className="truncate text-xs leading-4 text-muted-foreground">
          <AgentDetail agent={agent} />
        </span>
      </span>
      <span className="shrink-0 text-2xs leading-[18px] tabular-nums text-muted-foreground">
        {formatTrayAgentElapsed(agent.stateStartedAt, now, intlLocale)}
      </span>
    </button>
  )
}

function WorktreeSection({
  worktree,
  indented,
  now
}: {
  worktree: TrayAgentPanelWorktree
  indented: boolean
  now: number
}): React.JSX.Element {
  const Icon = worktree.kind === 'folder-workspace' ? Folder : GitBranch
  const { repoId, worktreeId, hostId } = worktree
  return (
    <div role="group" aria-label={worktree.name}>
      <button
        type="button"
        data-tray-nav=""
        onClick={() => void window.api.trayPanel.openWorktree({ repoId, worktreeId, hostId })}
        className={`${ROW_CLASS} mt-0.5 h-6 items-center gap-1.5 pr-2 ${indented ? 'pl-[26px]' : 'pl-2'}`}
      >
        <Icon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
        <span className="shrink-0 text-xs font-medium text-foreground">{worktree.name}</span>
        {worktree.branch ? (
          <span className="truncate font-mono text-2xs text-muted-foreground">
            {worktree.branch}
          </span>
        ) : null}
      </button>
      {worktree.agents.map((agent) => (
        <AgentRow
          key={agent.paneKey}
          agent={agent}
          worktree={worktree}
          indented={indented}
          now={now}
        />
      ))}
    </div>
  )
}

function ProjectSection({
  project,
  showHeader,
  now
}: {
  project: TrayAgentPanelProject
  showHeader: boolean
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  // Fold at once; main's next snapshot confirms it.
  const [collapsed, setCollapsed] = useState(project.collapsed)
  const [confirmed, setConfirmed] = useState(project.collapsed)
  if (confirmed !== project.collapsed) {
    setConfirmed(project.collapsed)
    setCollapsed(project.collapsed)
  }
  const toggle = (): void => {
    setCollapsed(!collapsed)
    void window.api.trayPanel.setProjectCollapsed(project.key, !collapsed)
  }
  const worktrees = project.worktrees.map((worktree) => (
    <WorktreeSection
      key={`${worktree.hostId ?? 'local'}::${worktree.worktreeId}`}
      worktree={worktree}
      indented={showHeader}
      now={now}
    />
  ))
  if (!showHeader) {
    return <>{worktrees}</>
  }
  return (
    <section className="mt-0.5 first:mt-0">
      <button
        type="button"
        data-tray-nav=""
        aria-expanded={!collapsed}
        aria-label={
          collapsed
            ? t('trayPanel.expandProject', 'Expand {{project}}', { project: project.name })
            : t('trayPanel.collapseProject', 'Collapse {{project}}', { project: project.name })
        }
        onClick={toggle}
        className={`${ROW_CLASS} h-7 items-center gap-1.5 px-2`}
      >
        <ChevronDown
          aria-hidden="true"
          className={`size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${collapsed ? '-rotate-90' : ''}`}
        />
        <span className="truncate text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {project.name}
          {project.hostLabel ? (
            <span className="font-normal normal-case tracking-normal"> · {project.hostLabel}</span>
          ) : null}
        </span>
        <TrayAgentPanelLaneCounts counts={project.counts} />
      </button>
      {collapsed ? null : worktrees}
    </section>
  )
}

export function TrayAgentPanelList({
  snapshot
}: {
  snapshot: TrayAgentPanelSnapshot
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(ELAPSED_TICK_MS)
  if (snapshot.projects.length === 0) {
    return (
      <div className="flex h-20 items-center justify-center gap-2 text-[13px] text-muted-foreground">
        <Circle aria-hidden="true" className="size-3.5" />
        {t('trayPanel.empty', 'No agents running')}
      </div>
    )
  }
  return (
    <div className="px-1.5 pb-1.5 pt-1">
      {snapshot.projects.map((project) => (
        <ProjectSection
          key={project.key}
          project={project}
          showHeader={snapshot.showProjectHeaders}
          now={now}
        />
      ))}
    </div>
  )
}
