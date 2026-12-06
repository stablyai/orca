import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import type { MobileWebShellSessionState } from '../session/mobile-web-shell-session-contract'
import {
  formatMobileWebShellDevFacts,
  isDevelopmentBuild
} from '../diagnostics/mobile-web-shell-dev-facts'

export function ShellDevFacts({
  state,
  droppedBinaryFrames
}: {
  state: Extract<MobileWebShellSessionState, { kind: 'ready' }>
  droppedBinaryFrames: number
}) {
  if (!isDevelopmentBuild()) {
    return null
  }
  return (
    <View
      className="absolute bottom-2 left-2 rounded-full bg-card px-2 py-0.5"
      pointerEvents="none"
    >
      <Text variant="caption" tone="muted" testID="mobile-web-shell-dev-facts">
        {formatMobileWebShellDevFacts({
          buildId: state.buildId,
          totalBytes: state.totalBytes,
          elapsedMs: state.elapsedMs,
          droppedBinaryFrames
        })}
      </Text>
    </View>
  )
}
