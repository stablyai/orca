import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { ActivityRowButton } from '@/components/bots/work/ActivityRowButton'
import {
  agentToolDisplayName,
  agentToolPreviewInput,
  formatAgentToolPreviewLine
} from '../../../../../../../shared/agent-status/presentation/agent-tool-preview'
import type { WorkflowRunAgent } from '../../../../../../../shared/agent-status/presentation/workflow-run-view'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { workflowAgentViewId } from '#shared/native-chat/transcript/subagents/native-chat-workflow-agent-view'
import { SubagentElapsed } from '../../../subagents/NativeChatSubagentRun'
import { WorkerDockRowHoverCard } from './WorkerDockRowHoverCard'
import { WorkerDockRowLine } from './WorkerDockRowLine'
import { WorkerDockGrow } from './WorkerDockGrow'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import { workerDockAgentFacts } from './worker-dock-agent-facts'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import { sayNativeChatSubagentGroupWith } from '../../../subagents/native-chat-subagent-group-words-text'
import { WORKFLOW_GLYPH, workflowStateWord } from './worker-dock-workflow-words'
import { workerDockActivityInput, workerDockAgentLabel } from './worker-dock-activity-words'

function agentTime(agent: WorkflowRunAgent, visible: boolean): React.ReactNode {
  if (agent.state === 'running' && agent.startedAt !== undefined) {
    return <SubagentElapsed startedAt={agent.startedAt} settledAt={null} counting={visible} />
  }
  return agent.durationMs === undefined ? null : (
    <SubagentElapsed startedAt={0} settledAt={agent.durationMs} counting={false} />
  )
}

/** One agent of a workflow run; opens its own transcript once it has one. */
export function WorkerDockWorkflowAgentRow({
  agent,
  phaseTitle,
  visible,
  onOpen
}: {
  agent: WorkflowRunAgent
  /** The phase it is listed under, which its row does not repeat. */
  phaseTitle: string
  visible: boolean
  onOpen?: (agentId: string, opener: HTMLElement) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { agentId, state } = agent
  const word = workflowStateWord(t, state)
  const time = agentTime(agent, visible)
  const facts = workerDockAgentFacts(agent)
  const activity =
    state === 'running'
      ? formatAgentToolPreviewLine(
          { toolName: agent.toolName, toolInput: agent.activity },
          false,
          true
        )
      : ''
  const tool = state === 'running' ? agentToolDisplayName(agent.toolName) : ''
  const open =
    agentId && onOpen
      ? (event: React.MouseEvent<HTMLElement>) => onOpen(agentId, event.currentTarget)
      : undefined
  const fullInput =
    state === 'running'
      ? agentToolPreviewInput({ toolName: agent.toolName, toolInput: agent.activity }, false, true)
      : ''
  // Without a hover card nothing else says it whole.
  const input = open ? workerDockActivityInput(agent.toolName, fullInput) : fullInput
  const tokens =
    agent.tokens && state !== 'queued'
      ? sayNativeChatSubagentGroupWith(t)('tokens', {
          value0: formatContextTokenCount(agent.tokens)
        })
      : ''
  const title = workerDockAgentLabel(agent.label, phaseTitle)
  const ended =
    state !== 'running' && agent.durationMs !== undefined
      ? formatNativeChatDuration(agent.durationMs / 1000, t)
      : ''
  // The mark and a time say running, done or failed; every other state needs its word.
  const plain = time !== null && (state === 'running' || state === 'done' || state === 'failed')
  return (
    <WorkerDockGrow as="li" data-worker-dock-workflow-agent={state}>
      <WorkerDockRowHoverCard
        details={
          open && (facts || activity || agent.error)
            ? {
                title: agent.label,
                state: word,
                failed: state === 'failed',
                time,
                doing: activity,
                failure: agent.error,
                facts
              }
            : null
        }
      >
        <ActivityRowButton
          disabled={!open}
          aria-label={[agent.label, word, agent.error, ended, facts].filter(Boolean).join(' · ')}
          aria-description={activity || undefined}
          data-native-chat-agent-row={agentId ? workflowAgentViewId(agentId) : undefined}
          onClick={open}
          className={cn(
            'w-full rounded-md px-1 py-0.5',
            open &&
              'hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
          )}
          icon={
            // The nested title's line is shorter than the icon column.
            <span className="-mt-1 flex">
              <WorkerDockGlyph glyph={WORKFLOW_GLYPH[state]} />
            </span>
          }
          nested={{ settled: state !== 'running' && state !== 'failed' }}
          title={
            <WorkerDockRowLine
              title={title}
              detail={
                open && agent.error ? (
                  agent.error
                ) : tool || input ? (
                  <>
                    {tool}
                    {input ? (
                      <span className="font-mono text-2xs">
                        {tool ? ' ' : null}
                        {input}
                      </span>
                    ) : null}
                  </>
                ) : null
              }
            />
          }
          meta={
            <>
              {/* A wide row has room for what the hover card says. */}
              {tokens ? <span className="@max-[30rem]/dock-row:hidden">{tokens} · </span> : null}
              {plain ? null : word}
              {!plain && time ? ' · ' : null}
              {time}
            </>
          }
          detail={
            // Nothing opens to say it, so it stays in full.
            agent.error && !open ? (
              <span className="block break-words text-2xs text-muted-foreground">
                {agent.error}
              </span>
            ) : undefined
          }
        />
      </WorkerDockRowHoverCard>
    </WorkerDockGrow>
  )
}
