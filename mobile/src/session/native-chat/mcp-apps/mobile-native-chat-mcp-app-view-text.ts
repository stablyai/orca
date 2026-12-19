import type { Warning } from './mobile-native-chat-mcp-app-warning'
import { translate, type Translate } from '../../../i18n/mobile-i18n'

/** Why a view is not drawn, in the person's words; a refusal this build does not know reads as unavailable. */
export function mobileNativeChatMcpAppViewFailureText(
  error: string,
  t: Translate = translate
): string {
  switch (error) {
    case 'not_running':
      return t(
        'session.nativeChatMcpApp.failure.notRunning',
        'The agent is not running, so this view cannot be loaded. Tap to try again.'
      )
    case 'unsupported':
      return t(
        'session.nativeChatMcpApp.failure.unsupported',
        'This chat’s computer or agent cannot show MCP App views.'
      )
    case 'resource_unavailable':
      return t(
        'session.nativeChatMcpApp.failure.resourceUnavailable',
        'The MCP server did not provide this view.'
      )
    case 'too_large':
      return t('session.nativeChatMcpApp.failure.tooLarge', 'This view is too large to show.')
    case 'not_found':
    case 'session_not_found':
      return t('session.nativeChatMcpApp.failure.notFound', 'This view is no longer available.')
    default:
      return t(
        'session.nativeChatMcpApp.failure.unavailable',
        'The view could not be loaded. Tap to try again.'
      )
  }
}

/** What the card says after a tool call the view made did not run or failed. */
export function mobileNativeChatMcpAppViewCallFailureText(
  error: string,
  t: Translate = translate
): string {
  switch (error) {
    case 'busy':
      return t('session.nativeChatMcpApp.call.busy', 'A tool call from this view is still running.')
    case 'storage':
      return t(
        'session.nativeChatMcpApp.call.storage',
        'The phone could not save the retry warning. The tool was not called.'
      )
    case 'unknown':
      return t(
        'session.nativeChatMcpApp.call.unknown',
        'The tool may already have run. Check the result before trying again.'
      )
    case 'desktop-required':
      return t(
        'session.nativeChatMcpApp.call.desktopRequired',
        'Run this tool from the chat on a computer to confirm it.'
      )
    case 'not_allowed':
      return t(
        'session.nativeChatMcpApp.call.notAllowed',
        'The view asked for a tool it may not use.'
      )
    case 'refused':
      return t(
        'session.nativeChatMcpApp.call.refused',
        'The tool call from the view was not allowed.'
      )
    case 'not_running':
      return t(
        'session.nativeChatMcpApp.call.notRunning',
        'The agent is not running, so the view cannot use its tools.'
      )
    case 'unsupported':
      return t(
        'session.nativeChatMcpApp.call.unsupported',
        'This version of the agent cannot run tool calls from a view.'
      )
    default:
      return t('session.nativeChatMcpApp.call.failed', 'A tool call from the view failed.')
  }
}

export function mcpAppWarningText(pending: Warning, t: Translate) {
  if (pending.cleanup || (pending.receipt && pending.notDispatched)) {
    return {
      message: pending.cleanup
        ? t(
            'session.nativeChatMcpApp.cleanup',
            'The phone could not clear the local reservation. Retry cleanup without running the tool again.'
          )
        : t(
            'session.nativeChatMcpApp.notDispatched',
            'The tool was not sent. Check host storage and clear the receipt before retrying.'
          ),
      action: t('session.nativeChatMcpApp.retryCleanup', 'Retry cleanup')
    }
  }
  if (pending.delivered) {
    return {
      message: t(
        'session.nativeChatMcpApp.unconfirmed',
        'Result received. Retry the receipt confirmation without running the tool again.'
      ),
      action: t('session.nativeChatMcpApp.retryReceipt', 'Retry confirmation')
    }
  }
  return {
    message: mobileNativeChatMcpAppViewCallFailureText('unknown', t),
    action: t('session.nativeChatMcpApp.checked', 'I checked the result')
  }
}
