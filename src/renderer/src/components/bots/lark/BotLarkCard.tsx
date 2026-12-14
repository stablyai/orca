import React, { Suspense, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { LarkIcon } from '@/components/icons/LarkIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { refreshBotLark, useBotLark } from '@/lib/bot-lark-state'
import { larkMembersOf, type Bot, type BotLarkApp } from '../../../../../shared/bot-types'
import { LARK_LEGACY_GROUP_MODE } from '../../../../../shared/connector-bot-lark-contract'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { AttentionDot } from '../AttentionDot'
import { copyConnectorDiagnostics } from '../bot-connector-diagnostics-copy'
import { BotConnectorSection } from '../bot-connector-people'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { BotConnectorRow } from '../BotConnectorRow'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { botErrorMessage } from '../bot-presentation'
import { BotWhoCanAskInsetList } from '../BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'
import { useBotComputerLabel } from '../use-bot-host-label'
import { CopyFieldRow } from './BotLarkSetupSteps'
import { larkCardFace, larkPendingLabel } from './bot-lark-card-face'
import { formatLarkPairingCommand, larkAppDisplayName, larkAppSettingsUrl } from './lark-setup-step'

const BotLarkSetupDialog = lazyWithRetry(() =>
  import('./BotLarkSetupDialog').then((module) => ({ default: module.BotLarkSetupDialog }))
)

const LARK = { id: 'lark', Icon: LarkIcon } as const

function LarkCardCallout({
  title,
  action,
  spaced,
  children
}: {
  title: string
  action?: React.ReactNode
  spaced?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={`mb-3 ${spaced ? 'space-y-2' : 'space-y-1.5'} rounded-lg border border-border bg-card p-3`}
    >
      <div className="flex items-center gap-2">
        <AttentionDot />
        <p className="min-w-0 flex-1 text-xs font-medium text-foreground">{title}</p>
        {action}
      </div>
      {children}
    </div>
  )
}

async function withBusy(
  setBusy: (busy: boolean) => void,
  work: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await work()
  } finally {
    setBusy(false)
  }
}

export function BotLarkCard({
  bot,
  app,
  title,
  defaultOpen
}: {
  bot: Bot
  app: BotLarkApp
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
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

  const people = useMemo((): BotWhoCanAskService => {
    const ownerId = face.live?.ownerOpenId ?? app.ownerOpenId ?? null
    const ownerName = face.live?.ownerName ?? app.ownerName ?? null
    return {
      listed: (members) => larkMembersOf(members, app.appId),
      stamp: { source: 'lark', workspaceId: app.appId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botLarkCalls(bot.hostId).people({ appId: app.appId, query })
        if (!res.ok) {
          return res
        }
        return {
          ok: true,
          value: {
            members: res.value.people.map((p) => ({ id: p.openId, name: p.name || p.openId })),
            complete: true
          }
        }
      },
      errorMessage: () =>
        t('bots.lark.whoCanAsk.loadFailed', 'Could not load people from {{service}}. Try again.', {
          service
        }),
      searchPlaceholder: t('bots.lark.whoCanAsk.searchIn', 'Search people in {{org}}', {
        org: place
      }),
      peopleHeading: t('bots.lark.whoCanAsk.peopleIn', 'People in {{org}}', { org: place }),
      addLabel: t('bots.whoCanAsk.addPeople', 'Add people'),
      noMatch: (query) => ({
        title: t('bots.lark.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
        detail: t(
          'bots.lark.whoCanAsk.noMatchDetail',
          'People {{name}} has seen in {{org}} appear here.',
          { name: bot.name, org: place }
        )
      }),
      ownerId,
      ownerName,
      kind: 'lark',
      connector: service,
      workspace: place,
      outsiders: t(
        'bots.lark.whoCanAsk.outsiders',
        'Everyone else in {{org}} is told that only the owner or invited people can ask.',
        { org: place }
      ),
      notYet: t('bots.lark.whoCanAsk.notYet', 'Reconnect {{service}} to add people from {{org}}.', {
        service,
        org: place
      }),
      accessRequests: null
    }
  }, [
    app.appId,
    app.ownerName,
    app.ownerOpenId,
    bot.hostId,
    bot.name,
    face.live,
    place,
    service,
    t
  ])

  const checkApproval = (): Promise<void> =>
    withBusy(setCheckingApproval, async () => {
      try {
        const res = await botLarkCalls(bot.hostId).checkApproval({ appId: app.appId })
        if (!res.ok) {
          toast.error(
            t('bots.lark.connection.checkFailed', 'Could not check {{service}} approval status.', {
              service
            })
          )
          return
        }
        void refreshBotLark(bot.hostId)
      } catch (error: unknown) {
        toast.error(botErrorMessage(error))
      }
    })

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
      if (!res.ok) {
        toast.error(
          t('bots.lark.connection.removeFailed', 'Could not remove {{service}}. Try again.', {
            service
          })
        )
        return
      }
      void refreshBotHost(bot.hostId)
      void refreshBotLark(bot.hostId)
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
  }

  const appName = larkAppDisplayName(app.botName, bot.name, face.live?.botName)
  const mentionOnly = (face.live?.groupMode ?? LARK_LEGACY_GROUP_MODE) === 'mention_only'
  const howToAsk = mentionOnly
    ? t(
        'bots.lark.connection.howToAskMentionOnly',
        'Send a direct message to <code>{{name}}</code>, or mention <code>@{{name}}</code> in a group. Group-read access is off, so continue a thread with another <code>@{{name}}</code>.',
        { name: appName, ...HOW_TO_ASK_ESCAPED }
      )
    : t(
        'bots.lark.connection.howToAsk',
        'Send a direct message to <code>{{name}}</code>, or mention <code>@{{name}}</code> in a group to start a thread. Reply inside the thread to continue.',
        { name: appName, ...HOW_TO_ASK_ESCAPED }
      )

  const pairingCode = face.kind === 'pairing-needed' ? face.live?.pairingCode : undefined
  const lead =
    face.kind === 'credentials-unreadable' ? (
      <LarkCardCallout
        title={t('bots.connector.credentialsUnreadable', 'Couldn’t read credentials')}
        action={
          <Button size="xs" variant="outline" onClick={() => setUpdatingCredentials(true)}>
            {t('bots.lark.connection.updateCredentials', 'Update credentials')}
          </Button>
        }
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.lark.connection.credentialsUnreadableDetail',
            'Couldn’t read the saved {{service}} credentials on {{host}}. They may have been saved by another copy of Orca. Setting it up again replaces saved {{service}} apps for all agents here.',
            { service, host: hostLabel }
          )}
        </p>
      </LarkCardCallout>
    ) : face.kind === 'host-start-failed' ? (
      <LarkCardCallout title={t('bots.connector.failedToStart', 'Failed to start')}>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.lark.connection.hostStartFailedDetail',
            'Couldn’t start {{service}} on {{host}}. Check file permissions or restart Orca.',
            { service, host: hostLabel }
          )}
        </p>
      </LarkCardCallout>
    ) : face.kind === 'auth-error' ? (
      <LarkCardCallout
        title={t('bots.lark.connection.disconnected', 'Disconnected')}
        action={
          <Button size="xs" variant="outline" onClick={() => setUpdatingCredentials(true)}>
            {t('bots.lark.connection.updateCredentials', 'Update credentials')}
          </Button>
        }
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.lark.connection.failedDetail',
            '{{service}} rejected the saved credentials. The app may have been deleted or its App Secret changed.',
            { service }
          )}
        </p>
      </LarkCardCallout>
    ) : face.kind === 'pending-admin' ? (
      <LarkCardCallout
        title={larkPendingLabel(Boolean(face.live?.activationPending))}
        action={
          <Button
            size="xs"
            variant="outline"
            disabled={checkingApproval}
            onClick={() => void checkApproval()}
          >
            {t('bots.lark.setup.checkAgain', 'Check again')}
          </Button>
        }
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          <BotHowToAsk
            text={
              face.live?.activationPending
                ? t(
                    'bots.lark.connection.pendingActivationDetail',
                    '<strong>{{name}}</strong>’s app version is not released in {{service}} yet. Publish it in the developer console; @mentions and direct messages start working then.',
                    { name: appName, service, ...HOW_TO_ASK_ESCAPED }
                  )
                : t(
                    'bots.lark.connection.pendingAdminDetail',
                    'An org admin in {{org}} must approve group-message access before {{name}} can follow replies without <code>@{{name}}</code>.',
                    { org: place, name: appName, ...HOW_TO_ASK_ESCAPED }
                  )
            }
          />
        </p>
      </LarkCardCallout>
    ) : pairingCode ? (
      <LarkCardCallout
        title={t('bots.lark.connection.pairingNeeded', 'Pairing needed')}
        spaced
        action={
          <Button size="xs" variant="outline" onClick={() => void refreshBotLark(bot.hostId)}>
            {t('bots.lark.setup.checkAgain', 'Check again')}
          </Button>
        }
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.lark.manual.pairingPrompt',
            'Send this message in a direct message to {{name}} in {{service}} so Orca knows you own the app.',
            { name: appName, service }
          )}
        </p>
        <CopyFieldRow
          text={formatLarkPairingCommand(pairingCode)}
          label={t('bots.lark.manual.copyPairingCode', 'Copy pairing message')}
        />
      </LarkCardCallout>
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
        </>
      }
    >
      {updatingCredentials ? (
        <Suspense fallback={null}>
          <BotLarkSetupDialog
            bot={bot}
            replaceApp={{
              appId: app.appId,
              region: app.region,
              ...(face.live?.groupMode ? { groupMode: face.live.groupMode } : {})
            }}
            open
            onOpenChange={setUpdatingCredentials}
          />
        </Suspense>
      ) : null}
    </BotConnectorRow>
  )
}
