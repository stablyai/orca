import { translate } from '../../../i18n/mobile-i18n'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import { isLogicalClientCutoverError } from '../../../transport/connection/logical-client-cutover-error'
import { RpcIncompatibleReplyError } from '../../../transport/rpc/rpc-incompatible-reply-error'
import { PROJECT_RUNTIME_REPAIR_REQUIRED_CODE } from '../../../../../src/shared/execution-host/project-runtime-repair-message'
import {
  SESSION_TABS_CHAT_FORK_CLI_MUSE_RUNTIME_CAPABILITY,
  SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY
} from '../../../../../src/shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { createdTerminalDesktopWarning } from '../mobile-session-terminal-reply-schema'

export function hostSupportsMobileChatFork(
  hostCapabilities: readonly string[] | undefined,
  agent: string
): boolean {
  if (hostCapabilities?.includes(SESSION_TABS_CHAT_FORK_CLI_RUNTIME_CAPABILITY) !== true) {
    return false
  }
  return (
    agent !== 'muse' ||
    hostCapabilities.includes(SESSION_TABS_CHAT_FORK_CLI_MUSE_RUNTIME_CAPABILITY)
  )
}

export function mobileChatForkCreateReplyMessage(
  agentName: string,
  response: RpcResponse
): string | null {
  if (!response.ok) {
    return mobileChatForkRefusalMessage(agentName, response.error.code)
  }
  return createdTerminalDesktopWarning(response.result)
    ? translate(
        'session.chatForkFeedback.desktopTabHidden',
        '{{agentName}} opened in a CLI, but its desktop tab could not be shown. Check open tabs on the host before retrying.',
        { agentName }
      )
    : null
}

export function mobileChatForkRefusalMessage(agentName: string, code: string): string {
  const guidance =
    code === 'chat_fork_anchor_changed'
      ? translate('session.chatForkFeedback.anchorChanged', 'Select a tab and try again.')
      : code === 'chat_fork_runtime_incompatible'
        ? translate(
            'session.chatForkFeedback.runtimeIncompatible',
            'Open the chat in a native workspace on its host and try again.'
          )
        : code === 'chat_fork_source_unavailable'
          ? translate(
              'session.chatForkFeedback.sourceUnavailable',
              "Check that the chat has a saved conversation and review the agent's command and settings on the host, then try again."
            )
          : code === PROJECT_RUNTIME_REPAIR_REQUIRED_CODE
            ? translate(
                'session.chatForkFeedback.runtimeRepairRequired',
                'Review Project Runtime settings on the host and restore native Windows execution for this chat, then try again.'
              )
            : translate(
                'session.chatForkFeedback.reconnectCheckTabs',
                'Reconnect and check open tabs on the host before retrying.'
              )
  return translate(
    'session.chatForkFeedback.openFailedWithGuidance',
    'Could not open {{agentName}} in a new CLI. {{guidance}}',
    { agentName, guidance }
  )
}

export function mobileChatForkRequestFailureMessage(agentName: string, error: unknown): string {
  return isRpcDeliveryUnknown(error) ||
    isLogicalClientCutoverError(error) ||
    error instanceof RpcIncompatibleReplyError
    ? translate(
        'session.chatForkFeedback.mayHaveOpened',
        '{{agentName}} may have opened. Reconnect and check open tabs on the host before retrying.',
        { agentName }
      )
    : translate(
        'session.chatForkFeedback.openFailed',
        'Could not open {{agentName}} in a new CLI. Check the chat and host settings, then try again.',
        { agentName }
      )
}
