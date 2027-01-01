import { QuickCommandRecovery } from '../../../../src/terminal/quick-commands/quick-command-recovery'
import { WorkspaceRoute } from '../../../../src/navigation/workspace-route'
import { MobileSessionRouteScreen } from '../../../../src/session/MobileSessionRouteScreen'

// Render screen directly: native sibling imports a shell module that throws in browsers, and manifest imports every route.
export default function MobileSessionScreen() {
  return (
    <QuickCommandRecovery>
      <WorkspaceRoute>
        <MobileSessionRouteScreen />
      </WorkspaceRoute>
    </QuickCommandRecovery>
  )
}
