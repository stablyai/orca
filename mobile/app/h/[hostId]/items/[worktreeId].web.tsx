import { withWorkspaceRoute } from '../../../../src/navigation/workspace-route'
import { MobileBotItemsScreen } from '../../../../src/bots/MobileBotItemsScreen'

// Render screen directly: native sibling imports a shell module that throws in browsers, and manifest imports every route.
export default withWorkspaceRoute(MobileBotItemsScreen)
