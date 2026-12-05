import { translate } from '../../../i18n/mobile-i18n'

/** Why a view is not drawn, in the person's words; a refusal this build does not know reads as unavailable. */
export function mobileNativeChatMcpAppViewFailureText(error: string): string {
  switch (error) {
    case 'not_running':
      return translate(
        'chat.nativeChatMcpApp.failure.notRunning',
        'The agent is not running, so this view cannot be loaded. Tap to try again.'
      )
    case 'unsupported':
      return translate(
        'chat.nativeChatMcpApp.failure.unsupported',
        'This chat’s computer or agent cannot show MCP App views.'
      )
    case 'resource_unavailable':
      return translate(
        'chat.nativeChatMcpApp.failure.resourceUnavailable',
        'The MCP server did not provide this view.'
      )
    case 'too_large':
      return translate('chat.nativeChatMcpApp.failure.tooLarge', 'This view is too large to show.')
    case 'not_found':
    case 'session_not_found':
      return translate(
        'chat.nativeChatMcpApp.failure.notFound',
        'This view is no longer available.'
      )
    default:
      return translate(
        'chat.nativeChatMcpApp.failure.unavailable',
        'The view could not be loaded. Tap to try again.'
      )
  }
}

/** What the card says after a tool call the view made did not run or failed. */
export function mobileNativeChatMcpAppViewCallFailureText(error: string): string {
  switch (error) {
    case 'not_allowed':
      return translate(
        'chat.nativeChatMcpApp.call.notAllowed',
        'The view asked for a tool it may not use.'
      )
    case 'refused':
      return translate(
        'chat.nativeChatMcpApp.call.refused',
        'The tool call from the view was not allowed.'
      )
    case 'not_running':
      return translate(
        'chat.nativeChatMcpApp.call.notRunning',
        'The agent is not running, so the view cannot use its tools.'
      )
    case 'unsupported':
      return translate(
        'chat.nativeChatMcpApp.call.unsupported',
        'This version of the agent cannot run tool calls from a view.'
      )
    default:
      return translate('chat.nativeChatMcpApp.call.failed', 'A tool call from the view failed.')
  }
}
