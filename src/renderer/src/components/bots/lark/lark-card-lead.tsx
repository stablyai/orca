// The callout a Feishu/Lark connector row shows above its details, per card-face kind.
import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotLarkApp } from '../../../../../shared/bot-types'
import { AttentionDot } from '../AttentionDot'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { CopyFieldRow } from './BotLarkSetupSteps'
import { larkPendingAdminLabel, larkPendingLabel, type LarkCardFace } from './bot-lark-card-face'
import {
  formatLarkPairingCommand,
  larkAdminApprovalUrl,
  larkAppSettingsUrl
} from './lark-setup-step'
import type { ConnectorLarkAppStatus } from '../../../../../shared/connector-bot-lark-contract'

function LarkCardCallout(p: {
  title: string
  detail: React.ReactNode
  action?: React.ReactNode
  spaced?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={`mb-3 ${p.spaced ? 'space-y-2' : 'space-y-1.5'} rounded-lg border border-border bg-card p-3`}
    >
      <div className="flex items-center gap-2">
        <AttentionDot />
        <p className="min-w-0 flex-1 text-xs font-medium text-foreground">{p.title}</p>
        {p.action}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{p.detail}</p>
      {p.children}
    </div>
  )
}

export function LarkCardLead(p: {
  face: LarkCardFace
  app: BotLarkApp
  service: string
  hostLabel: string
  appName: string
  place: string
  checkingApproval: boolean
  onUpdateCredentials: () => void
  onCheckApproval: () => void
  onRefresh: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { face, app, service, hostLabel, appName, place, checkingApproval } = p
  const live: ConnectorLarkAppStatus | null = face.live
  const checkAgain = (
    <Button size="xs" variant="outline" disabled={checkingApproval} onClick={p.onCheckApproval}>
      {t('bots.lark.setup.checkAgain', 'Check again')}
    </Button>
  )
  const updateCreds = (
    <Button size="xs" variant="outline" onClick={p.onUpdateCredentials}>
      {t('bots.lark.connection.updateCredentials', 'Update credentials')}
    </Button>
  )
  if (face.kind === 'credentials-unreadable') {
    return (
      <LarkCardCallout
        title={t('bots.connector.credentialsUnreadable', 'Couldn’t read credentials')}
        detail={t(
          'bots.lark.connection.credentialsUnreadableDetail',
          'Couldn’t read the saved {{service}} credentials on {{host}}. They may have been saved by another copy of Orca. Setting it up again replaces saved {{service}} apps for all agents here.',
          { service, host: hostLabel }
        )}
        action={updateCreds}
      />
    )
  }
  if (face.kind === 'host-start-failed') {
    return (
      <LarkCardCallout
        title={t('bots.connector.failedToStart', 'Failed to start')}
        detail={t(
          'bots.lark.connection.hostStartFailedDetail',
          'Couldn’t start {{service}} on {{host}}. Check file permissions or restart Orca.',
          { service, host: hostLabel }
        )}
      />
    )
  }
  if (face.kind === 'auth-error') {
    return (
      <LarkCardCallout
        title={t('bots.lark.connection.disconnected', 'Disconnected')}
        detail={t(
          'bots.lark.connection.failedDetail',
          '{{service}} rejected the saved credentials. The app may have been deleted or its App Secret changed.',
          { service }
        )}
        action={updateCreds}
      />
    )
  }
  if (face.kind === 'pending-enable') {
    return (
      <LarkCardCallout
        title={larkPendingLabel()}
        spaced
        detail={
          <BotHowToAsk
            text={t(
              'bots.lark.connection.pendingActivationDetail',
              '<strong>{{name}}</strong>’s app version is not released in {{service}} yet. Publish it in the developer console; @mentions and direct messages start working then.',
              { name: appName, service, ...HOW_TO_ASK_ESCAPED }
            )}
          />
        }
        action={checkAgain}
      >
        <CopyFieldRow
          text={larkAppSettingsUrl(app.region, app.appId)}
          label={t('bots.lark.setup.copyAppSettingsLink', 'Copy app settings link')}
        />
      </LarkCardCallout>
    )
  }
  if (face.kind === 'pending-admin') {
    return (
      <LarkCardCallout
        title={larkPendingAdminLabel()}
        spaced
        detail={
          <BotHowToAsk
            text={t(
              'bots.lark.connection.pendingAdminDetail',
              'An org admin in {{org}} must approve group-message access before {{name}} can follow replies without <code>@{{name}}</code>.',
              { org: place, name: appName, ...HOW_TO_ASK_ESCAPED }
            )}
          />
        }
        action={checkAgain}
      >
        <CopyFieldRow
          text={larkAdminApprovalUrl(app.region, app.appId)}
          label={t('bots.lark.setup.copyAdminLink', 'Copy admin approval link')}
        />
      </LarkCardCallout>
    )
  }
  const pairingCode = face.kind === 'pairing-needed' ? live?.pairingCode : undefined
  return pairingCode ? (
    <LarkCardCallout
      title={t('bots.lark.connection.pairingNeeded', 'Pairing needed')}
      spaced
      detail={t(
        'bots.lark.manual.pairingPrompt',
        'Send this message in a direct message to {{name}} in {{service}} so Orca knows you own the app.',
        { name: appName, service }
      )}
      action={
        <Button size="xs" variant="outline" onClick={p.onRefresh}>
          {t('bots.lark.setup.checkAgain', 'Check again')}
        </Button>
      }
    >
      <CopyFieldRow
        text={formatLarkPairingCommand(pairingCode)}
        label={t('bots.lark.manual.copyPairingCode', 'Copy pairing message')}
      />
    </LarkCardCallout>
  ) : null
}
