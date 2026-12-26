import { AgentStateDot, type AgentDotState } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { useTranslate } from '@/i18n/use-translate'
import { WorkerDockGlyph } from '../tools/tasks/dock/WorkerDockGlyph'
import type { WorkerDockGlyph as WorkerDockGlyphName } from '../tools/tasks/dock/worker-dock-card-order'
import type { NativeChatSubagentState } from '../../../../../shared/native-chat/native-chat-types'

const DOT_STATE: Record<NativeChatSubagentState, AgentDotState> = {
  working: 'working',
  idle: 'idle',
  completed: 'done',
  failed: 'failed',
  stopped: 'interrupted',
  unverifiable: 'unverifiable'
}

const STILL_GLYPH: Partial<Record<NativeChatSubagentState, WorkerDockGlyphName>> = {
  working: 'running',
  idle: 'queued',
  completed: 'done',
  failed: 'failed'
}

/** The agents strip's status glyph, so a subagent reads the same on every surface. `still` draws
 *  the dock's marks, for the sheet its rows open. */
export function NativeChatSubagentStatusIcon({
  state,
  staticWorking = false,
  still = false
}: {
  state: NativeChatSubagentState
  staticWorking?: boolean
  still?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const glyph = still ? STILL_GLYPH[state] : undefined
  if (glyph) {
    return (
      <span role="img" aria-label={agentStateLabel(DOT_STATE[state], t)} className="inline-flex">
        <WorkerDockGlyph glyph={glyph} />
      </span>
    )
  }
  if (staticWorking && state === 'working') {
    return (
      <span
        aria-label={agentStateLabel('working', t)}
        className="inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center"
      >
        <span className="block size-1.5 rounded-full bg-agent-working" />
      </span>
    )
  }
  // The words beside it say the state; the glyph adds no tooltip of its own.
  return <AgentStateDot state={DOT_STATE[state]} size="sm" title={null} />
}
