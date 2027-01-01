import { Activity, CircleDashed, Loader2, LoaderCircle } from 'lucide-react'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { AgentWorkingSpinner } from './AgentWorkingSpinner'
import { AgentStateDot } from './AgentStateDot'
import { AgentProgressRing } from './AgentProgressRing'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { handlePulseAnimationStart } from '@/components/ui/shared-animation-clock'
import { WorkerDockGlyph } from '@/components/native-chat/tools/tasks/dock/WorkerDockGlyph'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'

// Temporary audit sheet: every agent "working" indicator, copied with its call-site classes.
const ROWS: [string, string, React.ReactNode][] = [
  [
    'A',
    'StatusIndicator (card status lane) · 10px',
    <StatusIndicator key="a" status="working" showTooltip={false} />
  ],
  ['B', 'Card title row · 12px', <AgentWorkingSpinner key="b" size={12} />],
  [
    'C',
    'AgentStateDot sm (agent rows, tabs, dashboard) · 10px',
    <AgentStateDot key="c" state="working" size="sm" title={null} />
  ],
  [
    'D',
    'AgentStateDot md · 12px',
    <AgentStateDot key="d" state="working" size="md" title={null} />
  ],
  ['E', 'Slot jump menu · 8px', <AgentWorkingSpinner key="e" size={8} />],
  ['F', 'WorkerDock row · 10px', <AgentWorkingSpinner key="f" size={10} />],
  ['G', 'BotPanelRow · 12px', <AgentWorkingSpinner key="g" size={12} />],
  ['H', 'BotChatOriginIcon badge · 7px', <AgentWorkingSpinner key="h" size={7} />],
  ['I', 'NativeChatEventRow badge · 7px', <AgentWorkingSpinner key="i" size={7} />],
  [
    'J',
    'Agent mark-stack badge · static dot size-1.5',
    <span key="j" className="block size-1.5 rounded-full bg-agent-working" />
  ],
  [
    'K',
    'Lineage toggle (child worktree) · pulsing dot',
    <span
      key="k"
      onAnimationStart={handlePulseAnimationStart}
      className="block size-1.5 rounded-full bg-agent-working agent-working-pulse"
    />
  ],
  ['L', 'WorkerDock chip · 3x3 dot wave', <WorkerDockGlyph key="l" glyph="running" chip />],
  [
    'M',
    'Bot preview on edge · static CircleDashed',
    <CircleDashed key="m" className="size-2.5 text-agent-working" />
  ],
  [
    'N',
    'BotItemStatusIcon working · static half-filled ring',
    <svg
      key="n"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={4.8}
      className="size-2.5 overflow-visible text-agent-working"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 4.4a7.6 7.6 0 0 1 0 15.2z" fill="currentColor" stroke="none" />
    </svg>
  ],
  [
    'O',
    'Monitoring · Activity glyph',
    <Activity key="o" className="size-3 text-agent-working-text" strokeWidth={2.4} />
  ],
  ['P', 'AgentProgressRing 42%', <AgentProgressRing key="p" percent={42} className="size-2.5" />],
  [
    'Q',
    'Chat demo "Working…" · LoadingSpinner (Loader2) size-4 grey',
    <span key="q" className="text-chat-foreground-faint">
      <AgentWorkingSpinner size={16} classic={<LoadingSpinner className="size-4" />} />
    </span>
  ],
  [
    'R',
    'Raw Loader2 animate-spin (worktree creation, tab create, etc.)',
    <Loader2 key="r" className="size-3.5 animate-spin text-muted-foreground" />
  ],
  [
    'S',
    'Raw LoaderCircle animate-spin (AI vault, card surface)',
    <LoaderCircle key="s" className="size-3.5 animate-spin text-muted-foreground" />
  ]
]

const sheet = (experimentalNewAgentLoader: boolean) =>
  defineFixture({
    width: 520,
    store: { settings: { ...getDefaultSettings('/home/test'), experimentalNewAgentLoader } },
    render: () => (
      <ul className="flex flex-col gap-2 p-2 text-xs">
        {ROWS.map(([id, label, node]) => (
          <li key={id} className="flex items-center gap-3">
            <span className="w-4 font-mono text-muted-foreground">{id}</span>
            <span className="flex size-5 items-center justify-center">{node}</span>
            <span className="text-muted-foreground">{label}</span>
          </li>
        ))}
      </ul>
    )
  })

export const all = sheet(false)
export const allNewLoader = sheet(true)
