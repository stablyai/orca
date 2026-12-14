import React, { Suspense, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { DingTalkIcon } from '@/components/icons/DingTalkIcon'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { refreshBotHost } from '@/lib/bot-catalog'
import { botDingTalkCalls } from '@/lib/bot-dingtalk-calls'
import { refreshBotDingTalk, useBotDingTalk } from '@/lib/bot-dingtalk-state'
import { dingtalkMembersOf, type Bot, type BotDingTalkApp } from '../../../../../shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { AttentionDot } from '../AttentionDot'
import { copyConnectorDiagnostics } from '../bot-connector-diagnostics-copy'
import { BotConnectorSection } from '../bot-connector-people'
import type { BotConnectorTitle } from '../bot-connector-titles'
import { BotConnectorRow } from '../BotConnectorRow'
import { BotHowToAsk } from '../BotHowToAsk'
import { botErrorMessage } from '../bot-presentation'
import { BotWhoCanAskInsetList } from '../BotWhoCanAskInsetList'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'
import { CopyFieldRow } from '../lark/BotLarkSetupSteps'
import { useBotComputerLabel } from '../use-bot-host-label'
import { dingtalkCardFace } from './bot-dingtalk-card-face'
import { useDingTalkHowToAsk } from './BotDingTalkSetupSteps'
import { formatDingTalkPairingCommand } from './dingtalk-setup-step'

const BotDingTalkSetupDialog = lazyWithRetry(() =>
  import('./BotDingTalkSetupDialog').then((module) => ({
    default: module.BotDingTalkSetupDialog
  }))
)

const DINGTALK = { id: 'dingtalk', Icon: DingTalkIcon } as const

function Callout(p: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mb-3 space-y-1.5 rounded-lg border border-border bg-card p-3">
      <div className="flex items-center gap-2">
        <AttentionDot />
        <p className="min-w-0 flex-1 text-xs font-medium text-foreground">{p.title}</p>
        {p.action}
      </div>
      {p.children}
    </div>
  )
}

export function BotDingTalkCard({
  bot,
  app,
  title,
  defaultOpen
}: {
  bot: Bot
  app: BotDingTalkApp
  title?: BotConnectorTitle
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const view = useBotDingTalk(bot.hostId)
  const face = dingtalkCardFace(app, view)
  const [updatingCredentials, setUpdatingCredentials] = useState(false)
  const isLocal = bot.hostId === LOCAL_EXECUTION_HOST_ID
  const hostLabel = useBotComputerLabel(bot.hostId) ?? t('bots.host.thisComputer', 'this computer')
  const service = t('bots.dingtalk.serviceName', 'DingTalk')
  const robotName = face.live?.robotName ?? app.robotName
  const robot = robotName ?? bot.name

  const people = useMemo((): BotWhoCanAskService => {
    return {
      listed: (members) => dingtalkMembersOf(members, app.clientId),
      stamp: { source: 'dingtalk', workspaceId: app.clientId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botDingTalkCalls(bot.hostId).people({ clientId: app.clientId, query })
        if (!res.ok) {
          return res
        }
        return {
          ok: true,
          value: {
            members: res.value.people.map((p) => ({ id: p.staffId, name: p.name })),
            complete: true
          }
        }
      },
      errorMessage: () =>
        t('bots.dingtalk.whoCanAsk.loadFailed', 'Could not load people from DingTalk. Try again.'),
      searchPlaceholder: t(
        'bots.dingtalk.whoCanAsk.search',
        'Search people who messaged {{name}}',
        {
          name: robot
        }
      ),
      peopleHeading: t('bots.dingtalk.whoCanAsk.peopleSeen', 'People who messaged {{name}}', {
        name: robot
      }),
      addLabel: t('bots.whoCanAsk.addPeople', 'Add people'),
      noMatch: (query) => ({
        title: t('bots.dingtalk.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
        detail: t(
          'bots.dingtalk.whoCanAsk.noMatchDetail',
          'People appear here after they message {{name}} in DingTalk.',
          { name: robot }
        )
      }),
      ownerId: face.live?.ownerStaffId ?? app.ownerStaffId ?? null,
      ownerName: face.live?.ownerName ?? app.ownerName ?? null,
      kind: 'dingtalk',
      connector: service,
      workspace: robotName ?? null,
      outsiders: t(
        'bots.dingtalk.whoCanAsk.outsiders',
        'Everyone else is told that only the owner or invited people can ask.'
      ),
      notYet: t('bots.dingtalk.whoCanAsk.notYet', 'Reconnect DingTalk to add people.'),
      accessRequests: null
    }
  }, [
    app.clientId,
    app.ownerName,
    app.ownerStaffId,
    bot.hostId,
    face.live,
    robot,
    robotName,
    service,
    t
  ])

  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: t('bots.dingtalk.connection.removeTitle', 'Remove {{name}} from DingTalk?', {
        name: bot.name
      }),
      description: t(
        'bots.dingtalk.connection.removeNote',
        'Removing stops new work from DingTalk and clears its credentials from {{host}}. It does not delete the robot in DingTalk.',
        { host: hostLabel }
      ),
      confirmLabel: t('bots.dingtalk.connection.removeConfirm', 'Remove'),
      confirmVariant: 'destructive'
    })
    if (!ok) {
      return
    }
    try {
      const res = await botDingTalkCalls(bot.hostId).disconnect({
        botId: bot.id,
        clientId: app.clientId
      })
      if (!res.ok) {
        toast.error(
          t('bots.dingtalk.connection.removeFailed', 'Could not remove DingTalk. Try again.')
        )
        return
      }
      void refreshBotHost(bot.hostId)
      void refreshBotDingTalk(bot.hostId)
    } catch (error: unknown) {
      toast.error(botErrorMessage(error))
    }
  }

  const howToAsk = useDingTalkHowToAsk(robotName)
  const updateAction = (
    <Button size="xs" variant="outline" onClick={() => setUpdatingCredentials(true)}>
      {t('bots.dingtalk.connection.updateCredentials', 'Update credentials')}
    </Button>
  )
  const pairingCode = face.live?.pairingCode
  const lead =
    face.kind === 'credentials-unreadable' ? (
      <Callout
        title={t('bots.connector.credentialsUnreadable', 'Couldn’t read credentials')}
        action={updateAction}
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.dingtalk.connection.credentialsUnreadableDetail',
            'Couldn’t read the saved DingTalk credentials on {{host}}. Setting it up again replaces saved DingTalk robots for all agents here.',
            { host: hostLabel }
          )}
        </p>
      </Callout>
    ) : face.kind === 'host-start-failed' ? (
      <Callout title={t('bots.connector.failedToStart', 'Failed to start')}>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.dingtalk.connection.hostStartFailedDetail',
            'Couldn’t start DingTalk on {{host}}. Check file permissions or restart Orca.',
            { host: hostLabel }
          )}
        </p>
      </Callout>
    ) : face.kind === 'auth-error' ? (
      <Callout
        title={t('bots.dingtalk.connection.disconnected', 'Disconnected')}
        action={updateAction}
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.dingtalk.connection.authErrorDetail',
            'DingTalk rejected the saved credentials. The robot may have been deleted or its Client Secret changed.'
          )}
        </p>
      </Callout>
    ) : face.kind === 'pairing-needed' ? (
      <Callout
        title={t('bots.dingtalk.connection.pairingNeeded', 'Pairing needed')}
        action={
          <Button size="xs" variant="outline" onClick={() => void refreshBotDingTalk(bot.hostId)}>
            {t('bots.dingtalk.connection.checkAgain', 'Check again')}
          </Button>
        }
      >
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'bots.dingtalk.pair.cardLead',
            'Send this message to {{name}} in a DingTalk direct chat so Orca knows you own the robot.',
            { name: robot }
          )}
        </p>
        {pairingCode ? (
          <CopyFieldRow
            text={formatDingTalkPairingCommand(pairingCode)}
            label={t('bots.dingtalk.pair.copy', 'Copy pairing message')}
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            {t('bots.dingtalk.pair.noCode', 'Too many codes this hour. Try again later.')}
          </p>
        )}
      </Callout>
    ) : null

  return (
    <BotConnectorRow
      connector={DINGTALK}
      name={title ?? service}
      description={face.description}
      status={face.status}
      checking={view.status === 'loading'}
      bot={bot}
      howToAsk={howToAsk}
      people={people}
      defaultOpen={defaultOpen}
      lead={lead}
      update={{
        label: t('bots.dingtalk.connection.exportDiagnostics', 'Export diagnostics'),
        onClick: () =>
          void copyConnectorDiagnostics(
            () => botDingTalkCalls(bot.hostId).exportDiagnostics({ clientId: app.clientId }),
            {
              exportFailed: t(
                'bots.dingtalk.connection.diagnosticsFailed',
                'Could not export DingTalk diagnostics.'
              ),
              copied: t(
                'bots.dingtalk.connection.diagnosticsCopied',
                'Diagnostics copied to clipboard'
              ),
              copyFailed: t(
                'bots.dingtalk.connection.diagnosticsCopyFailed',
                'Could not copy diagnostics to clipboard'
              )
            }
          )
      }}
      remove={{
        label: t('bots.connector.removeFrom', 'Remove from {{place}}…', { place: service }),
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
                  ? t('bots.dingtalk.connection.listens', 'Listens while {{host}} is awake.', {
                      host: hostLabel
                    })
                  : t(
                      'bots.dingtalk.connection.listensServer',
                      'Listens while {{host}} is running.',
                      {
                        host: hostLabel
                      }
                    )}
              </p>
            </div>
          </BotConnectorSection>
          <BotWhoCanAskInsetList bot={bot} service={people} />
        </>
      }
    >
      {updatingCredentials ? (
        <Suspense fallback={null}>
          <BotDingTalkSetupDialog
            bot={bot}
            replaceClientId={app.clientId}
            open
            onOpenChange={setUpdatingCredentials}
          />
        </Suspense>
      ) : null}
    </BotConnectorRow>
  )
}
