import { Activity, Bot, CircleHelp, SquareTerminal, Workflow } from 'lucide-react-native'
import type { AgentSessionBackgroundTask } from '../../../../../../src/shared/agent-session/background-tasks/agent-session-background-task-wire'
import type { MobilePalette } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

type TaskKind = AgentSessionBackgroundTask['kind']

export function BackgroundTaskKindIcon({
  kind,
  size,
  color
}: {
  kind: TaskKind
  size: number
  /** Defaults to the kind's tone, where a monitor reads as live. */
  color?: string
}): React.JSX.Element {
  const colors = useMobileColors()
  const props = { size, color: color ?? kindIconColor(colors, kind), strokeWidth: 2 }
  switch (kind) {
    case 'agent':
      return <Bot {...props} />
    case 'command':
      return <SquareTerminal {...props} />
    case 'monitor':
      return <Activity {...props} />
    case 'workflow':
      return <Workflow {...props} />
    case 'unknown':
      return <CircleHelp {...props} />
  }
}

function kindIconColor(colors: MobilePalette, kind: TaskKind): string {
  return kind === 'monitor' ? colors.agentWorking : colors.textMuted
}
