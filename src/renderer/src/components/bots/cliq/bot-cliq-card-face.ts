import type { IntegrationCardStatusTone } from '@/components/integrations/presentation/integration-card-shell'
import { translate } from '@/i18n/i18n'
import type { BotCliqView } from '@/lib/bot-cliq-state'
import type { BotCliqBot } from '../../../../../shared/bot-types'
import { BOT_CLIQ_OFF, cliqWebUrl } from '../../../../../shared/connector-bot-cliq-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../../../shared/connector-bot-slack-contract'
import { signedOutConnectorFace } from '../orca-cloud-sign-in'
import { botCliqErrorMessage } from './bot-cliq-copy'
import type { CliqSignIn } from './cliq-setup-step'

export type CliqCardFace = {
  description: string
  status: { label: string; tone: IntegrationCardStatusTone } | null
  /** The owner's Zoho sign-in in the bot's organization, while the cloud has one. */
  signIn: CliqSignIn | null
}

export function cliqCardFace(
  cliq: BotCliqBot,
  view: BotCliqView,
  hostName: string | null
): CliqCardFace {
  const description = cliqWebUrl(cliq.dataCenter).replace('https://', '')
  if (view.status === 'loading') {
    return {
      description,
      status: {
        label: translate('settings.bots.cliqStatus.checking', 'Checking'),
        tone: 'neutral'
      },
      signIn: null
    }
  }
  if (view.status === 'failed' && view.error === BOT_SLACK_DESKTOP_ERRORS.signedOut) {
    return { ...signedOutConnectorFace(), signIn: null }
  }
  if (view.status !== 'ready') {
    return {
      description: botCliqErrorMessage(view.status === 'off' ? BOT_CLIQ_OFF : view.error, hostName),
      status: {
        label: translate('settings.bots.cliqStatus.unknown', 'Can’t check'),
        tone: 'neutral'
      },
      signIn: null
    }
  }
  const signIn = view.cliq.orgs.find((entry) => entry.orgId === cliq.orgId) ?? null
  if (!signIn || signIn.expired) {
    return {
      description: translate(
        'bots.cliq.connection.signedOut',
        'Sign in to Zoho again so {{org}} can reach the bot.',
        { org: cliq.orgName || cliq.orgId }
      ),
      status: {
        label: translate('settings.bots.cliqStatus.signInNeeded', 'Sign-in needed'),
        tone: 'attention'
      },
      signIn
    }
  }
  return { description, status: null, signIn }
}
