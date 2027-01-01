import { useLayoutEffect, useState, type JSX } from 'react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { RepoMark } from '@/components/repo/RepoMark'
import { ThreadMarkState } from '@/components/sidebar/threads/unified/ThreadRowState'
import { ThreadPlace, ThreadRowLines } from '@/components/sidebar/threads/unified/ThreadRowLines'
import { ThreadRowFrame } from '@/components/sidebar/threads/unified/ThreadRowFrame'
import { ThreadRowTime } from '@/components/sidebar/threads/unified/ThreadRowTime'
import { AgentMarkIcon } from '@/components/sidebar/workspace-card/activity/AgentMarkIcon'
import { MarkBadgeGlyph } from '@/components/sidebar/workspace-card/activity/WorktreeCardAgentMarkStack'
import {
  CARD_TIME_SLOT_CLASS_NAME,
  CardWorkingSpinner,
  WorktreeCardStatusPill,
  WorktreeCardSlot
} from '@/components/sidebar/workspace-card/slots/WorktreeCardSlot'
import { MinimalWorktreeCardSample } from '@/components/sidebar/workspace-card/template/WorktreeCardStyleSample'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { EXAMPLE_PROJECT } from '@/components/contextual-tours/sidebar-view-example-project'

/** Half a minute over, as a row's clock may lag by that much and round down. */
const minutesBefore = (now: number, minutes: number): number => now - (minutes + 0.5) * 60_000

type ExampleAgent = {
  agent: 'claude' | 'codex'
  task: string
  /** A number is how many minutes ago it finished. */
  state: 'working' | 'needs' | number
}

type ExampleWorktree = {
  branch: string
  review: 'open' | 'merged'
  agents: ExampleAgent[]
}

// Branch names stay untranslated, like the ones they stand in for.
const exampleWorktrees = (t: Translate): ExampleWorktree[] => [
  {
    branch: 'fix-login',
    review: 'open',
    agents: [
      {
        agent: 'claude',
        task: t(
          'components.contextualTours.unifiedSidebar.view.exampleRedirectTask',
          'Fix the redirect loop'
        ),
        state: 'working'
      },
      {
        agent: 'codex',
        task: t(
          'components.contextualTours.unifiedSidebar.view.exampleTestsTask',
          'Add login tests'
        ),
        state: 'needs'
      }
    ]
  },
  {
    branch: 'dark-mode',
    review: 'merged',
    agents: [
      {
        agent: 'claude',
        task: t(
          'components.contextualTours.unifiedSidebar.view.exampleThemeTask',
          'Update the theme colors'
        ),
        state: 12
      }
    ]
  }
]

type ExampleProps = { worktrees: ExampleWorktree[]; now: number }

/** The most urgent agent speaks for its card. */
function cardStatus(agents: readonly ExampleAgent[], now: number): JSX.Element {
  const states = agents.map(({ state }) => state)
  if (states.includes('needs')) {
    return <WorktreeCardStatusPill signal={{ kind: 'needs', count: 1 }} />
  }
  if (states.includes('working')) {
    return (
      <span className={CARD_TIME_SLOT_CLASS_NAME}>
        <CardWorkingSpinner />
      </span>
    )
  }
  const latest = Math.min(...states.filter((state) => typeof state === 'number'))
  return <WorktreeCardSlot signal={{ kind: 'time', at: minutesBefore(now, latest) }} now={now} />
}

function ThreadsExample({ worktrees, now }: ExampleProps): JSX.Element[] {
  return worktrees.flatMap(({ branch, agents }, index) =>
    agents.map(({ agent, task, state }, agentIndex) => (
      <div key={task} className="pb-1">
        <ThreadRowFrame
          layout="detailed"
          label={task}
          selected={index === 0 && agentIndex === 0}
          onOpen={() => {}}
        >
          <ThreadRowLines
            title={task}
            above={
              <ThreadPlace
                icon={<RepoMark repo={EXAMPLE_PROJECT} />}
                name={EXAMPLE_PROJECT.displayName}
              />
            }
            below={<ThreadPlace name={branch} />}
            marks={<AgentTypeIcon monochrome agentType={agent} size={14} />}
            corner={
              typeof state === 'number' ? (
                <ThreadRowTime at={minutesBefore(now, state)} layout="corner" />
              ) : (
                <ThreadMarkState mark={state === 'needs' ? 'waiting' : state} />
              )
            }
          />
        </ThreadRowFrame>
      </div>
    ))
  )
}

function WorktreesExample({ worktrees, now }: ExampleProps): JSX.Element[] {
  return worktrees.map(({ branch, review, agents }, index) => (
    <MinimalWorktreeCardSample
      key={branch}
      branch={branch}
      active={index === 0}
      review={review}
      repo={<RepoMark repo={EXAMPLE_PROJECT} />}
      status={cardStatus(agents, now)}
      agents={
        <span className="inline-flex h-4 items-center gap-0.5">
          {agents.map(({ agent, task, state }) => (
            <span
              key={task}
              className="relative inline-flex size-3.5 shrink-0 items-center justify-center"
            >
              <AgentMarkIcon agentType={agent} active={typeof state !== 'number'} />
              {typeof state === 'number' ? null : <MarkBadgeGlyph badge={state} />}
            </span>
          ))}
        </span>
      }
    />
  ))
}

/** A new user's list is empty, so the view step shows a busy one in its place. */
export default function SidebarViewExample({
  workspaces,
  onShownChange
}: {
  workspaces: boolean
  onShownChange: (shown: boolean) => void
}): JSX.Element {
  const t = useTranslate()
  const worktrees = exampleWorktrees(t)
  const [now] = useState(Date.now)
  useLayoutEffect(() => {
    onShownChange(true)
    return () => onShownChange(false)
  }, [onShownChange])
  return (
    // Not inert itself, so clicks never reach the hidden list under it.
    <div
      data-sidebar-view-example=""
      className="absolute inset-0 z-10 animate-in overflow-hidden fade-in-0 duration-500 ease-out"
    >
      <div inert className="pr-2">
        <span className="flex py-1 pl-4 text-2xs font-medium text-muted-foreground">
          {t('components.contextualTours.unifiedSidebar.view.example', 'Example')}
        </span>
        {/* Each inset puts the rows' text under the heading's. */}
        <div className={cn('flex flex-col gap-0.5', workspaces ? 'pl-0.25' : 'pl-1.5')}>
          {workspaces ? (
            <WorktreesExample worktrees={worktrees} now={now} />
          ) : (
            <ThreadsExample worktrees={worktrees} now={now} />
          )}
        </div>
      </div>
    </div>
  )
}
