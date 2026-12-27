import { translate } from '../../../i18n/mobile-i18n'
import type { MobilePromptedAgentLaunch } from '../../../session/agent-launch/mobile-prompted-agent-launch'

/**
 * What sending review notes to a new agent says, and whether the notes count as sent. `hostUpdate`
 * is the shared update line for a computer too old to start an agent from a phone.
 */
export function diffReviewLaunchFeedback(
  result: MobilePromptedAgentLaunch,
  hostUpdate: string
): { sent: boolean; message: string } {
  switch (result.kind) {
    case 'not-started':
    case 'unconfirmed':
      return { sent: false, message: result.message }
    case 'host-update':
      return { sent: false, message: hostUpdate }
    case 'prompt-not-sent':
      // Notes stay unsent so Copy Notes and a later send still carry them.
      return {
        sent: false,
        message: translate(
          'session.useDiffReviewSendActions.promptNotSent',
          "The agent started, but the notes weren't sent. Use Copy Notes to paste them."
        )
      }
    case 'sent':
      // Warnings describe successful launches, so append them to success feedback.
      return {
        sent: true,
        message: result.warning
          ? translate(
              'session.useDiffReviewSendActions.notesSentWithWarning',
              'Review notes sent. {{warning}}',
              { warning: result.warning }
            )
          : translate('session.useDiffReviewSendActions.notesSent', 'Review notes sent')
      }
  }
}
