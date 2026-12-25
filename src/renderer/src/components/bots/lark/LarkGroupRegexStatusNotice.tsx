// Permission & event-subscription readiness callout for Feishu/Lark group regex triggers.
import React from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { BotLarkApp } from '#shared/bot-types'
import type { ConnectorLarkAppStatus } from '#shared/connector-bot-lark-contract'
import { AttentionDot } from '../needs-you/AttentionDot'
import { larkAppPermissionsUrl } from './lark-setup-step'

export function LarkGroupRegexStatusNotice(props: {
  app: BotLarkApp
  service: string
  live: ConnectorLarkAppStatus | null
  hasEnabledRules: boolean
  checkingApproval: boolean
  onCheckApproval: () => void
}): React.JSX.Element | null {
  const { app, service, live, hasEnabledRules, checkingApproval, onCheckApproval } = props
  const t = useTranslate()

  if (!live) {
    return null
  }
  const groupMsgStatus = live.groupMsgStatus ?? 'unknown'
  const wsDisconnected = live.wsState !== 'connected'
  const activeReady = groupMsgStatus === 'active' && !wsDisconnected

  if (activeReady && !hasEnabledRules) {
    return null
  }

  const openPermissions = (
    <Button
      type="button"
      variant="link"
      size="inlineText"
      onClick={() => openAppHttpLink(larkAppPermissionsUrl(app.region, app.appId))}
    >
      {t('bots.lark.connection.openPermissions', 'Open {{service}} permissions', { service })}
      <ExternalLink className="size-3" />
    </Button>
  )

  const recheckButton = (
    <Button
      type="button"
      size="xs"
      variant="outline"
      disabled={checkingApproval}
      onClick={onCheckApproval}
    >
      <RefreshCw className={checkingApproval ? 'size-3 animate-spin' : 'size-3'} />
      {t('bots.lark.setup.checkAgain', 'Check again')}
    </Button>
  )

  const title =
    groupMsgStatus === 'missing'
      ? t('bots.lark.regexTriggers.missingPermTitle', 'Missing group message permission')
      : groupMsgStatus === 'pending_admin'
        ? t('bots.lark.regexTriggers.pendingPermTitle', 'Group message permission pending approval')
        : wsDisconnected
          ? t('bots.lark.regexTriggers.wsOfflineTitle', 'Persistent event connection offline')
          : t('bots.lark.regexTriggers.unverifiedPermTitle', 'Verify group permissions and events')

  const detail =
    groupMsgStatus === 'missing'
      ? t(
          'bots.lark.regexTriggers.missingPermDetail',
          'Non-@ group triggers require the im:message.group_msg permission and the im.message.receive_v1 event subscribed via persistent connection in {{service}} (then publish a new app version).',
          { service }
        )
      : groupMsgStatus === 'pending_admin'
        ? t(
            'bots.lark.regexTriggers.pendingPermDetail',
            'An org admin must approve im:message.group_msg before non-@ group messages arrive. Also ensure im.message.receive_v1 is subscribed via persistent connection in {{service}}.',
            { service }
          )
        : wsDisconnected
          ? t(
              'bots.lark.regexTriggers.wsOfflineDetail',
              'Reconnect {{service}} so im.message.receive_v1 events can arrive over the persistent connection.',
              { service }
            )
          : t(
              'bots.lark.regexTriggers.unverifiedPermDetail',
              'Could not verify im:message.group_msg yet. Confirm im:message.group_msg and the im.message.receive_v1 persistent-connection event are enabled and published in {{service}}.',
              { service }
            )

  // Keep one persistent live region across warning -> active transitions so screen readers announce updates.
  return (
    <div role="status" aria-live="polite" className="mt-2">
      {activeReady ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {t(
            'bots.lark.regexTriggers.eventReminder',
            'Group message read permission (im:message.group_msg) is active. Confirm im.message.receive_v1 is subscribed via persistent connection and published in {{service}} if unmentioned messages do not wake the bot.',
            { service }
          )}
        </p>
      ) : (
        <div className="space-y-1.5 rounded-lg border border-border bg-card p-2.5 text-xs">
          <div className="flex items-center gap-2">
            <AttentionDot />
            <p className="min-w-0 flex-1 font-medium text-foreground">{title}</p>
            {recheckButton}
          </div>
          <p className="leading-relaxed text-muted-foreground">
            {detail} {openPermissions}
          </p>
        </div>
      )}
    </div>
  )
}
