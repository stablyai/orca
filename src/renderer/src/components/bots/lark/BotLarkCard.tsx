import React, { Suspense, useState } from 'react'
import { Copy, ExternalLink, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { refreshBotHost } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import { callBotRpc } from '@/lib/bot-hosts'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { refreshBotLark, useBotLark } from '@/lib/bot-lark-state'
import type { Bot, BotLarkApp } from '#shared/bot-types'
import { BOTS_LARK_SILENT_GROUP_DENIALS_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { larkEndpoints } from '#shared/connector-bot-lark-contract'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { AttentionDot } from '../needs-you/AttentionDot'
import { copyConnectorDiagnostics } from '../connectors/bot-connector-diagnostics-copy'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import type { BotConnectorTitle } from '../connectors/bot-connector-titles'
import { BotConnectorRow } from '../connectors/BotConnectorRow'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { botErrorMessage } from '../core/bot-presentation'
import { BotWhoCanAskInsetList } from '../access/BotWhoCanAskInsetList'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import { CopyFieldRow } from './BotLarkSetupSteps'
import { larkCardFace } from './bot-lark-card-face'
import { LarkHearAppsNote } from './LarkHearAppsNote'
import { useLarkWhoCanAsk } from './use-lark-who-can-ask'
import {
  formatLarkPairingCommand,
  larkAdminApprovalUrl,
  larkAppDisplayName,
  larkAppPermissionsUrl,
  larkAppSettingsUrl
} from './lark-setup-step'

const BotLarkSetupDialog = lazyWithRetry(() =>
  import('./BotLarkSetupDialog').then((module) => ({ default: module.BotLarkSetupDialog }))
)

const LARK = { id: 'lark', Icon: LarkIcon } as const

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

export function BotLarkCard(p: {
  bot: Bot
  app: BotLarkApp
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const { bot, app, title, defaultOpen } = p
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotLark(bot.hostId)
  const face = larkCardFace(app, view)
  const [checkingApproval, setCheckingApproval] = useState(false)
  const [updatingCredentials, setUpdatingCredentials] = useState(false)
  const isLocal = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const hostLabel = useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const service =
    app.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  const place = face.live?.tenantName || app.tenantName || service
  const people = useLarkWhoCanAsk(bot, app)
  const canSilence = useBotHostHas(bot.hostId, BOTS_LARK_SILENT_GROUP_DENIALS_CAPABILITY)
  const [savingDenials, setSavingDenials] = useState(false)

  const setSilentGroupDenials = async (silent: boolean): Promise<void> => {
    setSavingDenials(true)
    try {
      await callBotRpc(bot, 'bots.update', {
        botId: bot.id,
        updates: { larkGroupDenials: { appId: app.appId, silent } }
      })
      await refreshBotHost(bot.hostId)
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
    setSavingDenials(false)
  }

  const copyAdminApprovalLink = async (): Promise<void> => {
    await copyClipboardText({
      text: larkAdminApprovalUrl(app.region, app.appId),
      failureMessage: t(
        'bots.lark.connection.adminLinkCopyFailed',
        'Could not copy admin approval link'
      ),
      successMessage: t(
        'bots.lark.connection.adminLinkCopied',
        'Admin approval link copied to clipboard'
      )
    })
  }

  const checkApproval = async (): Promise<void> => {
    setCheckingApproval(true)
    try {
      const res = await botLarkCalls(bot.hostId).checkApproval({ appId: app.appId })
      if (res.ok) {
        void refreshBotLark(bot.hostId)
      } else {
        toast.error(
          t('bots.lark.connection.checkFailed', 'Could not check {{service}} approval status.', {
            service
          })
        )
      }
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
    setCheckingApproval(false)
  }

  const exportDiagnostics = (): Promise<boolean> =>
    copyConnectorDiagnostics(
      () => botLarkCalls(bot.hostId).exportDiagnostics({ appId: app.appId }),
      {
        exportFailed: t(
          'bots.lark.connection.diagnosticsFailed',
          'Could not export {{service}} diagnostics.',
          { service }
        ),
        copied: t('bots.lark.connection.diagnosticsCopied', 'Diagnostics copied to clipboard'),
        copyFailed: t(
          'bots.lark.connection.diagnosticsCopyFailed',
          'Could not copy diagnostics to clipboard'
        )
      }
    )

  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: t('bots.lark.connection.removeTitle', 'Remove {{name}} from {{place}}?', {
        name: bot.name,
        place
      }),
      description: t(
        'bots.lark.connection.removeNote',
        'Removing stops new work from {{service}} and clears its credentials from {{host}}. It does not delete the app in {{service}}.',
        { service, host: hostLabel }
      ),
      confirmLabel: t('bots.lark.connection.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    try {
      const res = await botLarkCalls(bot.hostId).disconnect({ botId: bot.id, appId: app.appId })
      if (res.ok) {
        void refreshBotHost(bot.hostId)
        void refreshBotLark(bot.hostId)
      } else {
        toast.error(
          t('bots.lark.connection.removeFailed', 'Could not remove {{service}}. Try again.', {
            service
          })
        )
      }
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
  }

  const appName = larkAppDisplayName(app.botName, bot.name, face.live?.botName)
  const isPendingAdmin = face.kind === 'pending-admin'
  const howToAsk = isPendingAdmin
    ? t(
        'bots.lark.connection.howToAskMentionOnly',
        'Send a direct message to <code>{{name}}</code>, or mention <code>@{{name}}</code> in a group (mention again for each follow-up).',
        { name: appName, ...HOW_TO_ASK_ESCAPED }
      )
    : t(
        'bots.lark.connection.howToAsk',
        'Send a direct message to <code>{{name}}</code>, or mention <code>@{{name}}</code> in a group. Reply to its messages to continue.',
        { name: appName, ...HOW_TO_ASK_ESCAPED }
      )

  const adminCopyLabel = t('bots.lark.setup.copyAdminLink', 'Copy admin approval link')
  const checkAgainLabel = t('bots.lark.setup.checkAgain', 'Check again')
  const updateCredsBtn = (
    <Button size="xs" variant="outline" onClick={() => setUpdatingCredentials(true)}>
      {t('bots.lark.connection.updateCredentials', 'Update credentials')}
    </Button>
  )
  const pairingCode = face.kind === 'pairing-needed' ? face.live?.pairingCode : undefined
  // Setting up again replaces every agent's saved credentials, so only the owner may.
  const unreadable = face.kind === 'credentials-unreadable'
  const lead =
    unreadable && bot.shareViewer ? (
      <LarkCardCallout
        title={t('bots.connector.credentialsUnreadable', 'Couldn’t read credentials')}
        detail={t(
          'bots.connector.credentialsUnreadableOwner',
          'Couldn’t read the saved credentials on {{host}}. The owner has to set it up again on that computer.',
          { host: hostLabel }
        )}
      />
    ) : unreadable ? (
      <LarkCardCallout
        title={t('bots.connector.credentialsUnreadable', 'Couldn’t read credentials')}
        detail={t(
          'bots.lark.connection.credentialsUnreadableDetail',
          'Couldn’t read the saved {{service}} credentials on {{host}}. They may have been saved by another copy of Orca. Setting it up again replaces saved {{service}} apps for all agents here.',
          { service, host: hostLabel }
        )}
        action={updateCredsBtn}
      />
    ) : face.kind === 'host-start-failed' ? (
      <LarkCardCallout
        title={t('bots.connector.failedToStart', 'Failed to start')}
        detail={t(
          'bots.lark.connection.hostStartFailedDetail',
          'Couldn’t start {{service}} on {{host}}. Check file permissions or restart Orca.',
          { service, host: hostLabel }
        )}
      />
    ) : face.kind === 'config-error' ? (
      <LarkCardCallout
        title={t('bots.lark.connection.disconnected', 'Disconnected')}
        detail={face.live?.wsFailureDetail}
      />
    ) : face.kind === 'auth-error' ? (
      <LarkCardCallout
        title={t('bots.lark.connection.disconnected', 'Disconnected')}
        detail={t(
          'bots.lark.connection.failedDetail',
          '{{service}} rejected the saved credentials. The app may have been deleted or its App Secret changed.',
          { service }
        )}
        action={updateCredsBtn}
      />
    ) : face.kind === 'pending-enable' ? (
      <LarkCardCallout
        title={t('bots.lark.connection.appNotEnabled', 'App not enabled')}
        spaced
        detail={
          <BotHowToAsk
            text={t(
              'bots.lark.connection.appNotEnabledDetail',
              'An org admin in {{org}} must enable {{name}} before direct messages or <code>@{{name}}</code> mentions work.',
              { org: place, name: appName, ...HOW_TO_ASK_ESCAPED }
            )}
          />
        }
        action={
          <Button
            size="xs"
            variant="outline"
            disabled={checkingApproval}
            onClick={() => void checkApproval()}
          >
            {checkAgainLabel}
          </Button>
        }
      >
        <CopyFieldRow text={larkAdminApprovalUrl(app.region, app.appId)} label={adminCopyLabel} />
      </LarkCardCallout>
    ) : face.kind === 'missing-send-permission' ? (
      <LarkCardCallout
        title={t('bots.lark.connection.cantSendReplies', 'Can’t send replies')}
        detail={
          <>
            {t(
              'bots.lark.connection.cantSendRepliesDetail',
              '{{name}} can’t reply in {{service}} until “Send messages as an app” is turned on and published.',
              { name: appName, service }
            )}{' '}
            <Button
              type="button"
              variant="link"
              size="inlineText"
              onClick={() => openAppHttpLink(larkAppPermissionsUrl(app.region, app.appId))}
            >
              {t('bots.lark.connection.openPermissions', 'Open {{service}} permissions', {
                service
              })}
              <ExternalLink className="size-3" />
            </Button>
          </>
        }
        action={
          <Button
            size="xs"
            variant="outline"
            disabled={checkingApproval}
            onClick={() => void checkApproval()}
          >
            {checkAgainLabel}
          </Button>
        }
      />
    ) : pairingCode ? (
      <LarkCardCallout
        title={t('bots.lark.connection.pairingNeeded', 'Pairing needed')}
        spaced
        detail={t(
          'bots.lark.manual.pairingPrompt',
          'Send this message in a direct message to {{name}} in {{service}} so Orca knows you own the app.',
          { name: appName, service }
        )}
        action={
          <Button size="xs" variant="outline" onClick={() => void refreshBotLark(bot.hostId)}>
            {checkAgainLabel}
          </Button>
        }
      >
        <CopyFieldRow
          text={formatLarkPairingCommand(pairingCode)}
          label={t('bots.lark.manual.copyPairingCode', 'Copy pairing message')}
        />
      </LarkCardCallout>
    ) : face.overQuota ? (
      <LarkCardCallout
        title={t('bots.lark.connection.planLimitReached', '{{service}} plan limit reached', {
          service
        })}
        detail={
          <>
            {t(
              'bots.lark.connection.planLimitDetail',
              'Your company’s {{service}} plan has no app usage left this month.',
              { service }
            )}{' '}
            <Button
              type="button"
              variant="link"
              size="inlineText"
              onClick={() => openAppHttpLink(larkEndpoints(app.region).adminConsoleUrl)}
            >
              {t('bots.lark.connection.openAdmin', 'Open {{service}} admin', { service })}
              <ExternalLink className="size-3" />
            </Button>
          </>
        }
      />
    ) : null

  return (
    <BotConnectorRow
      connector={LARK}
      name={title ?? service}
      description={face.description}
      status={face.status}
      checking={view.status === 'loading'}
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      defaultOpen={defaultOpen}
      lead={lead}
      extra={
        isPendingAdmin
          ? [
              {
                key: 'copy-admin-link',
                label: adminCopyLabel,
                icon: <Copy />,
                onClick: () => void copyAdminApprovalLink()
              },
              {
                key: 'check-again',
                label: checkAgainLabel,
                icon: <RefreshCw />,
                disabled: checkingApproval,
                onClick: () => void checkApproval()
              }
            ]
          : null
      }
      link={{
        label: t('bots.lark.connection.appSettings', '{{service}} app settings', { service }),
        onClick: () => openAppHttpLink(larkAppSettingsUrl(app.region, app.appId))
      }}
      update={{
        label: t('bots.lark.connection.exportDiagnostics', 'Export diagnostics'),
        onClick: () => void exportDiagnostics()
      }}
      remove={{
        label: t('bots.connector.removeFrom', 'Remove from {{place}}…', { place }),
        onSelect: () => void remove()
      }}
      body={
        <>
          <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
            <div className="mb-3 space-y-1.5 text-xs leading-5 text-muted-foreground">
              <p>
                <BotHowToAsk text={howToAsk} />
              </p>
              <p>
                {isLocal
                  ? t('bots.lark.connection.listensLocal', 'Listens while {{host}} is awake.', {
                      host: hostLabel
                    })
                  : t('bots.lark.connection.listensServer', 'Listens while {{host}} is running.', {
                      host: hostLabel
                    })}
              </p>
            </div>
          </BotConnectorSection>
          <BotWhoCanAskInsetList bot={bot} service={people} />
          {canSilence && !bot.shareViewer && people.outsiders !== null ? (
            <label className="mt-3 flex items-center justify-between gap-3 text-xs leading-5">
              {t(
                'bots.lark.connection.silentGroupDenials',
                'Stay silent when someone without access @mentions this bot in a group'
              )}
              <Switch
                checked={app.silentGroupDenials ?? false}
                disabled={savingDenials}
                pending={savingDenials ? 'saving' : undefined}
                onCheckedChange={(silent) => void setSilentGroupDenials(silent)}
              />
            </label>
          ) : null}
          <LarkHearAppsNote
            bot={bot}
            app={app}
            className="mt-2 text-xs leading-5 text-muted-foreground"
          />
        </>
      }
    >
      {updatingCredentials ? (
        <Suspense fallback={null}>
          <BotLarkSetupDialog
            bot={bot}
            replaceApp={{ appId: app.appId, region: app.region }}
            open
            onOpenChange={setUpdatingCredentials}
          />
        </Suspense>
      ) : null}
    </BotConnectorRow>
  )
}
