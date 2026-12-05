import { translate } from '@/i18n/i18n'
import type { AgentSessionMcpAppViewCallError } from '../../../../../shared/mcp-apps/mcp-app-view-record'
import type { NativeChatMcpAppViewFailure } from './native-chat-mcp-app-view-read-client'

/** Why a view is not drawn, in the person's words. */
export function nativeChatMcpAppViewFailureText(reason: NativeChatMcpAppViewFailure): string {
  switch (reason) {
    case 'not_running':
      return translate(
        'components.native-chat.mcpApp.failure.notRunning',
        'The agent is not running, so this view cannot be loaded.'
      )
    case 'unsupported':
      return translate(
        'components.native-chat.mcpApp.failure.unsupported',
        'This version of the agent cannot show MCP App views.'
      )
    case 'resource_unavailable':
      return translate(
        'components.native-chat.mcpApp.failure.resourceUnavailable',
        'The MCP server did not provide this view.'
      )
    case 'too_large':
      return translate(
        'components.native-chat.mcpApp.failure.tooLarge',
        'This view is too large to show.'
      )
    case 'not_found':
    case 'session_not_found':
      return translate(
        'components.native-chat.mcpApp.failure.notFound',
        'This view is no longer available.'
      )
    case 'unavailable':
      return translate(
        'components.native-chat.mcpApp.failure.unavailable',
        'The view could not be loaded.'
      )
  }
}

/** Whether asking again may show the view: the agent started since, or contact came back. */
export function isRetryableNativeChatMcpAppViewFailure(
  reason: NativeChatMcpAppViewFailure
): boolean {
  return reason === 'not_running' || reason === 'unavailable'
}

/** What the card says after a tool call the view made did not run or failed. */
export function nativeChatMcpAppViewCallFailureText(
  error: AgentSessionMcpAppViewCallError
): string {
  switch (error) {
    case 'not_allowed':
      return translate(
        'components.native-chat.mcpApp.call.notAllowed',
        'The view asked for a tool it may not use.'
      )
    case 'refused':
      return translate(
        'components.native-chat.mcpApp.call.refused',
        'The tool call from the view was not allowed.'
      )
    case 'not_running':
      return translate(
        'components.native-chat.mcpApp.call.notRunning',
        'The agent is not running, so the view cannot use its tools.'
      )
    case 'unsupported':
      return translate(
        'components.native-chat.mcpApp.call.unsupported',
        'This version of the agent cannot run tool calls from a view.'
      )
    case 'not_found':
    case 'session_not_found':
    case 'failed':
      return translate(
        'components.native-chat.mcpApp.call.failed',
        'A tool call from the view failed.'
      )
  }
}
