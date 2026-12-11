// A cloud bot's agent login (Claude or Codex) in its settings (DESIGN 6.5.1): whose it is, an invitation to take
// it over, or the pause when it's gone. Only the member themself can opt in; an admin can only ask.
import React from 'react'
import { Button } from '@/components/ui/button'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import type * as z from 'zod'
import type { AgentLoginView } from '../../../../shared/cloud-bots/cloud-bots-agent-login-wire'
import { SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { CloudBotDesignateMenu, type CloudBotMember } from './CloudBotDesignateMenu'
import { cloudBotLoginAgent, cloudBotLoginProvider } from './cloud-bot-login-provider'

type AgentLogin = z.infer<typeof AgentLoginView>

export type CloudBotAgentLoginHandlers = {
  useMine?: () => void
  withdraw?: () => void
  /** Admins: invite a teammate to hold the login (they accept in Orca). */
  designate?: (member: CloudBotMember) => void
  busy?: boolean
}

export function CloudBotAgentLoginRow({
  agentLogin,
  agent: botAgent,
  meUserId,
  handlers
}: {
  agentLogin: AgentLogin
  /** The bot's login agent, for when nobody holds the login yet. */
  agent: string
  meUserId: string | null
  handlers: CloudBotAgentLoginHandlers
}): React.JSX.Element {
  const t = useTranslate()
  const agent = cloudBotLoginAgent(agentLogin.holder?.agent ?? botAgent)
  const provider = cloudBotLoginProvider(agent)
  const { holder, invitation } = agentLogin
  const active = holder?.state === 'active'
  const mine = holder !== null && holder.userId === meUserId
  const invitedMe =
    invitation !== null && invitation !== undefined && invitation.userId === meUserId
  const icon = <AgentIcon agent={agent} size={14} />
  const title = !holder
    ? t('cloudBots.login.noneAgent', 'No {{provider}} login', { provider })
    : mine
      ? t('cloudBots.login.yoursAgent', 'Your {{provider}} login', { provider })
      : t('cloudBots.login.holderAgent', '{{name}}’s {{provider}} login', {
          name: holder.name,
          provider
        })
  const detail = !active
    ? t('cloudBots.login.paused', 'The bot is paused until a member lets it use their login.')
    : invitedMe
      ? t(
          'cloudBots.login.invitedAgent',
          'You’re asked to run this bot on your {{provider}} login instead.',
          { provider }
        )
      : invitation
        ? t('cloudBots.login.invitationPending', 'Waiting for {{name}} to accept.', {
            name: invitation.name
          })
        : mine
          ? t(
              'cloudBots.login.yoursDetailAgent',
              'Requests to this bot use your {{provider}} account.',
              { provider }
            )
          : t(
              'cloudBots.login.holderDetailAgent',
              'Requests to this bot use their {{provider}} account.',
              { provider }
            )
  const end = (
    <>
      {mine && active && handlers.withdraw ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={handlers.busy}
          onClick={handlers.withdraw}
        >
          {t('cloudBots.login.withdraw', 'Stop using mine')}
        </Button>
      ) : null}
      {(!active || invitedMe) && !mine && handlers.useMine ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={handlers.busy}
          onClick={handlers.useMine}
        >
          {invitedMe
            ? t('cloudBots.login.accept', 'Use my login')
            : t('cloudBots.needs.useMyLogin', 'Use my login')}
        </Button>
      ) : null}
      {!active && mine && handlers.useMine ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={handlers.busy}
          onClick={handlers.useMine}
        >
          {t('cloudBots.login.useAgain', 'Use mine again')}
        </Button>
      ) : null}
      {handlers.designate ? (
        <CloudBotDesignateMenu
          exclude={[meUserId, holder?.userId, invitation?.userId]}
          provider={provider}
          disabled={handlers.busy}
          onPick={handlers.designate}
        />
      ) : null}
    </>
  )
  return (
    <SettingsInsetRow
      icon={icon}
      title={title}
      detail={detail}
      wrapDetail
      end={end}
      wrapEnd="button"
    />
  )
}
