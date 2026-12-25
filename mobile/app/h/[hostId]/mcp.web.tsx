import { MobileMcpServersScreen } from '../../../src/mcp-servers/MobileMcpServersScreen'
import { withWorkspaceRoute } from '../../../src/navigation/workspace-route'

// Render screen directly: native sibling imports a shell module that throws in browsers, and manifest imports every route.
export default withWorkspaceRoute(function MobileMcpServersRoute() {
  return <MobileMcpServersScreen />
})
