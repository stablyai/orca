import { advanceBotToolsEpoch } from '../bots/tools/bot-tools-revision'
import { onMcpHostListSignInChanged } from './mcp-host-list-sign-in'
import { mcpHostListFolder } from './mcp-host-list-folder'

// An Orca sign-in to a host-list server is a list change its chats compare: only one whose server
// it is restarts (its digest names the grant, never a token refresh or a lost-login probe).
// Registered at boot, before any chat or `mcpServers` read takes the host list's epoch.
onMcpHostListSignInChanged((meta) => {
  if (!meta?.displayOnly) {
    advanceBotToolsEpoch(mcpHostListFolder())
  }
})
