import type { MobilePalette } from '../../theme/mobile-theme'
import { View } from '../../ui/primitives'
import type { ConnectionState } from '../../transport/connection/connection-state'
import {
  isConnectionDialing,
  type ConnectionVerdict
} from '../../transport/connection/connection-health'

export type StatusDotTone = 'success' | 'warning' | 'danger' | 'neutral'

const stateTones: Record<ConnectionState, StatusDotTone> = {
  connected: 'success',
  connecting: 'warning',
  handshaking: 'warning',
  reconnecting: 'warning',
  disconnected: 'neutral',
  'auth-failed': 'danger'
}

// Prefer verdict severity over transport state: reconnecting can already mean user-visible error, so dot must match label.
export function statusDotTone(state: ConnectionState, verdict?: ConnectionVerdict): StatusDotTone {
  if (verdict?.kind === 'unreachable' || verdict?.kind === 'auth-failed') {
    return 'danger'
  }
  if (verdict?.kind === 'warning' || (verdict && isConnectionDialing(verdict))) {
    return 'warning'
  }
  return stateTones[state] ?? 'neutral'
}

export function statusDotColor(
  colors: MobilePalette,
  state: ConnectionState,
  verdict?: ConnectionVerdict
): string {
  switch (statusDotTone(state, verdict)) {
    case 'success':
      return colors.statusGreen
    case 'warning':
      return colors.statusAmber
    case 'danger':
      return colors.statusRed
    case 'neutral':
      return colors.textMuted
  }
}

// Paper's status dot (Avatar board): 8 pt, success / warning / danger, offline in faint.
const TONE_CLASS: Record<StatusDotTone, string> = {
  success: 'size-2 rounded-full bg-success',
  warning: 'size-2 rounded-full bg-warning',
  danger: 'size-2 rounded-full bg-danger',
  neutral: 'size-2 rounded-full bg-faint-foreground'
}

export function StatusDot({
  state,
  verdict
}: {
  state: ConnectionState
  verdict?: ConnectionVerdict
}) {
  return <View className={TONE_CLASS[statusDotTone(state, verdict)]} />
}
