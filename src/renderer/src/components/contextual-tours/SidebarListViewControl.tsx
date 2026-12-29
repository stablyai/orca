import { useLayoutEffect, type JSX } from 'react'
import {
  noteSidebarViewInteraction,
  noteSidebarViewShown
} from '@/diagnostics/telemetry/feature-education-telemetry'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ReviewIcon } from '@/components/github/review-status-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { showWorkspaces, usePendingWorkspaceView } from './sidebar-view-choice'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { EXAMPLE_PROJECT } from './sidebar-view-example-project'
import { showsThreadListOnly } from '#shared/settings/unified-sidebar-view'

function AgentLine({ agent, width }: { agent: 'claude' | 'codex'; width: string }): JSX.Element {
  return (
    <span className="flex h-3 items-center gap-1.5">
      <AgentTypeIcon agentType={agent} size={9} />
      <span className={cn('h-1 rounded-full bg-foreground/25', width)} />
    </span>
  )
}

/** A folded Minimal card, as `SidebarViewExample` draws them beside the tour. */
function MiniCard({
  active = false,
  name,
  status,
  agents,
  review
}: {
  active?: boolean
  name: string
  status: string
  agents: { agent: 'claude' | 'codex'; dot?: string }[]
  review: 'open' | 'merged'
}): JSX.Element {
  return (
    <span
      className={cn(
        'flex flex-col gap-1.5 rounded-md px-1.5 py-1.5',
        active && 'bg-worktree-sidebar-accent'
      )}
    >
      <span className="flex h-2 items-center gap-1">
        <RepoMark repo={EXAMPLE_PROJECT} className="size-2 rounded-[2px] text-[5px]" />
        <span className={cn('h-1 rounded-full bg-foreground/60', name)} />
        <span className={cn('ml-auto rounded-full', status)} />
      </span>
      <span className="flex h-2.5 items-center gap-1 text-muted-foreground">
        {agents.map(({ agent, dot }) => (
          <span key={agent} className="relative flex">
            <AgentTypeIcon monochrome agentType={agent} size={9} />
            {dot ? (
              <span className={cn('absolute -right-0.5 -bottom-0.5 size-1 rounded-full', dot)} />
            ) : null}
          </span>
        ))}
        <ReviewIcon
          review={{ provider: 'github', state: review, status: 'success' }}
          className="ml-auto size-2.5"
        />
      </span>
    </span>
  )
}

/** Switches the sidebar, where `SidebarViewExample` stands in for the user's own list. */
export function SidebarListViewControl(): JSX.Element {
  const t = useTranslate()
  const savedThreads = useAppStoreKey('settings', showsThreadListOnly)
  const workspaces = usePendingWorkspaceView() ?? !savedThreads
  useLayoutEffect(() => {
    noteSidebarViewShown(workspaces ? 'workspaces' : 'threads')
  }, [workspaces])
  const views = [
    {
      value: 'threads',
      label: t('sidebar.unified.showThreads', 'Threads'),
      caption: t('components.contextualTours.unifiedSidebar.view.threads', 'Flattened agent list'),
      picture: (
        <span className="flex h-full flex-col justify-center gap-1.5 px-2">
          <AgentLine agent="claude" width="w-16" />
          <AgentLine agent="codex" width="w-12" />
          <AgentLine agent="claude" width="w-20" />
        </span>
      )
    },
    {
      value: 'workspaces',
      label: t('sidebar.unified.showWorkspaces', 'Workspaces'),
      caption: t(
        'components.contextualTours.unifiedSidebar.view.workspaces',
        'Agents grouped by git worktree'
      ),
      picture: (
        <span className="flex h-full flex-col justify-center gap-1">
          <MiniCard
            active
            name="w-9"
            status="h-1.5 w-5 bg-agent-question/60"
            agents={[
              { agent: 'claude', dot: 'bg-agent-working' },
              { agent: 'codex', dot: 'bg-agent-question' }
            ]}
            review="open"
          />
          <MiniCard
            name="w-11"
            status="h-1 w-2 bg-foreground/25"
            agents={[{ agent: 'claude' }]}
            review="merged"
          />
        </span>
      )
    }
  ]
  return (
    <RadioGroup
      aria-label={t('sidebar.unified.show', 'Show')}
      value={workspaces ? 'workspaces' : 'threads'}
      onValueChange={(value) => showWorkspaces(value === 'workspaces')}
      className="mt-3 grid-cols-2 gap-2.5"
    >
      {views.map(({ value, label, caption, picture }) => (
        <RadioGroupItem
          key={value}
          value={value}
          onClick={noteSidebarViewInteraction}
          className="group flex size-auto min-w-0 flex-col rounded-lg border-0 text-left"
        >
          <span
            aria-hidden
            className="block h-24 w-full [@media(max-height:280px)]:hidden rounded-lg border border-border bg-worktree-sidebar p-2 transition-colors group-hover:border-foreground/30 group-data-[state=checked]:border-foreground/70 group-data-[state=checked]:ring-1 group-data-[state=checked]:ring-foreground/70"
          >
            {picture}
          </span>
          <span className="mt-2 text-xs font-medium text-muted-foreground transition-colors group-hover:text-foreground group-data-[state=checked]:text-foreground">
            {label}
          </span>
          <span className="text-2xs leading-4 text-muted-foreground">{caption}</span>
        </RadioGroupItem>
      ))}
    </RadioGroup>
  )
}
