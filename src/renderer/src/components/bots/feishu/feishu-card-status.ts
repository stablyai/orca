import type { Translate } from '@/i18n/use-translate'
import type { FeishuLocalState } from '../../../../../shared/bots/feishu-local'
import type { BotConnectorStatus } from '../bot-connector-row-parts'

/** A Feishu connector row's badge: only states the owner should notice, never a healthy listener. */
export function feishuCardStatus(t: Translate, state: FeishuLocalState): BotConnectorStatus | null {
  switch (state.status) {
    case 'off':
    case 'listening':
      return null
    case 'connecting':
      return { label: t('bots.feishu.status.connecting', 'Connecting'), tone: 'neutral' }
    case 'pairing':
      return { label: t('bots.feishu.status.pairing', 'Pairing'), tone: 'neutral' }
    case 'awaiting-pair':
      return { label: t('bots.feishu.status.awaitingPair', 'Awaiting pairing'), tone: 'neutral' }
    case 'paused':
      return { label: t('bots.feishu.status.paused', 'Paused'), tone: 'neutral' }
    case 'retrying':
      return { label: t('bots.feishu.status.retrying', 'Retrying'), tone: 'warning' }
    case 'upload-permission':
      return {
        label: t('bots.feishu.status.uploadPermission', 'Upload permission needed'),
        tone: 'warning'
      }
    case 'permission':
      return { label: t('bots.feishu.status.permission', 'Permission needed'), tone: 'attention' }
    case 'subscription':
      return {
        label: t('bots.feishu.status.subscription', 'Event subscription needed'),
        tone: 'attention'
      }
    case 'cli-missing':
      return { label: t('bots.feishu.status.cliMissing', 'CLI not installed'), tone: 'attention' }
    case 'profile-changed':
      return {
        label: t('bots.feishu.status.profileChanged', 'Profile changed'),
        tone: 'attention'
      }
    case 'credentials-required':
      return {
        label: t('bots.feishu.status.credentialsRequired', 'Credentials needed'),
        tone: 'attention'
      }
    case 'disconnect-failed':
      return {
        label: t('bots.feishu.status.disconnectFailed', 'Disconnect failed'),
        tone: 'attention'
      }
    case 'expired':
      return { label: t('bots.feishu.status.expired', 'Pairing expired'), tone: 'attention' }
    case 'verification-failed':
      return {
        label: t('bots.feishu.status.verificationFailed', 'Verification failed'),
        tone: 'attention'
      }
    case 'review':
      return {
        label: t('bots.feishu.status.review', 'Delivery unconfirmed'),
        tone: 'attention'
      }
  }
}
