// @protected-copy: iMessage account, access and actions
import { useEffect, useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { connectorHostCall } from '@/lib/bot-connector-host-calls'
import { imessageState } from '@/lib/bot-imessage-state'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import type { Bot } from '../../../../../shared/bot-types'
import type { IMessageCard } from '../../../../../shared/connector-imessage-contract'
import type { IMessageManageAnswer } from '#shared/rpc-contract/connectors/connector-rpc-results'
import type { IMessageManagement } from '../../../../../shared/rpc-contract/bots-connector-setup-params'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { connectorDiagnosticsAction } from '../connectors/connector-card-actions'
import { BotConnectorRowFrame } from '../connectors/BotConnectorRow'
import { BotConnectorNotice } from '../connectors/BotConnectorNotice'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { WhoCanAskInset } from '../access/BotWhoCanAskInsetList'

type Operation = IMessageManagement['operation']
function pauseDetail(t: Translate, card: IMessageCard, name: string) {
  switch (card.deliveryUnknown ? undefined : card.problem) {
    case 'account':
      return t('bots.imessage.problemAccount', 'Messages is using a different account.')
    case 'chat':
      return t('bots.imessage.problemChat', 'The Messages chat no longer matches.')
    case 'database':
      return t('bots.imessage.problemDatabase', 'The Messages database changed.')
    case 'not-ready':
      return t('bots.imessage.problemNotReady', 'Messages isn’t ready yet.')
    case undefined:
      return card.deliveryUnknown
        ? t(
            'bots.imessage.uncertain',
            'A reply may not have been delivered. Check Messages before resuming.'
          )
        : t('bots.imessage.pauseHint', '{{name}} won’t answer messages sent while paused.', {
            name
          })
  }
}
function noticeFor(t: Translate, card: IMessageCard, host: string, name: string) {
  switch (card.status) {
    case 'connected':
      return null
    case 'paused':
      return {
        status: { label: t('bots.imessage.paused', 'Paused'), tone: 'neutral' },
        detail: pauseDetail(t, card, name),
        action: t('bots.imessage.resume', 'Resume'),
        operation: 'resume'
      } as const
    case 'permission':
      return {
        status: { label: t('bots.imessage.needsPermission', 'Needs permission'), tone: 'warning' },
        detail: t(
          'bots.imessage.permissionHint',
          '{{name}} needs access to Messages on {{host}} to read and reply.',
          { name, host }
        ),
        action: t('bots.imessage.grant', 'Allow access'),
        operation: 'allow'
      } as const
    case 'signed-out':
      return {
        status: { label: t('bots.imessage.signedOut', 'Signed out'), tone: 'attention' },
        detail: t('bots.imessage.signIn', 'Sign in to Messages as {{name}} on {{host}}.', {
          name: card.address,
          host
        }),
        action: t('bots.imessage.open', 'Open Messages'),
        operation: 'open'
      } as const
  }
}
export function BotIMessageCard({ bot, card }: { bot: Bot; card: IMessageCard }) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [busy, setBusy] = useState(false)
  const { hostId, name } = bot
  const { botId, generation, dedicated, address } = card
  const host = card.machineName.trim() || t('bots.imessage.mac', 'this Mac')
  const local = hostId === LOCAL_EXECUTION_HOST_ID && !isPairedWebClientWindow()
  const notice = noticeFor(t, card, host, name)
  useEffect(() => {
    if (!local) {
      return
    }
    const refresh = () => void manage(hostId, botId, generation, 'refresh').catch(() => {})
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [local, hostId, botId, generation])
  const remove = t('bots.imessage.remove', 'Remove iMessage…')
  async function run(operation: Operation) {
    if (!local) {
      toast.info(t('bots.imessage.local', 'Finish on {{host}}.', { host }))
      return
    }
    if (busy) {
      return
    }
    if (
      operation === 'remove' &&
      !(await confirm({
        title: t('bots.imessage.removeTitle', 'Remove iMessage?'),
        description: t(
          'bots.imessage.removeHint',
          '{{name}} will stop reading and replying on {{host}}. Your messages stay in Messages.',
          { name, host }
        ),
        confirmLabel: t('bots.imessage.removeConfirm', 'Remove'),
        confirmVariant: 'destructive'
      }))
    ) {
      return
    }
    setBusy(true)
    await manage(hostId, botId, generation, operation).catch(() => {
      toast.error(t('bots.imessage.actionError', 'Could not update iMessage. Try again.'))
    })
    setBusy(false)
  }
  return (
    <BotConnectorRowFrame
      icon={null}
      logo={<BotAppBrandLogo app={{ id: 'imessage', Icon: MessageCircle }} />}
      name={t('bots.imessage.name', 'iMessage')}
      description={
        dedicated
          ? t('bots.imessage.separate', 'Separate Apple Account')
          : t('bots.imessage.personal', 'Your Apple Account')
      }
      status={notice?.status ?? null}
      actions={{
        link: {
          label: t('bots.imessage.openIn', 'Open in Messages'),
          onClick: () => void run('open')
        },
        update: local
          ? connectorDiagnosticsAction(t, setBusy, () =>
              connectorHostCall<'bots.imessage.setup', { json: string }>(
                hostId,
                'bots.imessage.setup',
                {
                  action: 'manage',
                  operation: 'diagnostics',
                  botId,
                  generation
                }
              )
            )
          : null,
        stop:
          card.status === 'paused'
            ? null
            : { label: t('bots.imessage.pause', 'Pause'), onClick: () => void run('pause') },
        remove: { label: remove, onSelect: () => void run('remove'), disabled: busy }
      }}
      narrowSpans
    >
      {notice && (
        <div className="mt-2">
          <BotConnectorNotice
            actionLabel={notice.action}
            disabled={busy}
            onAction={() => void run(notice.operation)}
          >
            {notice.detail}
          </BotConnectorNotice>
        </div>
      )}
      <BotConnectorSection title={t('bots.connector.howToAsk', 'How to ask')}>
        <div className="mb-3 space-y-1.5 text-xs leading-5 text-muted-foreground">
          <p>
            {dedicated
              ? t('bots.imessage.message', 'Message {{name}} at', { name })
              : t('bots.imessage.messageSelf', 'Message yourself at')}{' '}
            <span className="inline-flex max-w-full items-center align-middle [&>code]:truncate">
              <BotHowToAsk
                text={t('bots.imessage.address', '<code>{{address}}</code>', {
                  address,
                  ...HOW_TO_ASK_ESCAPED
                })}
              />
              <CopyTextButton
                text={address}
                label={t('bots.imessage.copyAddress', 'Copy address')}
              />
            </span>
            {!dedicated && (
              <>
                <br />
                <BotHowToAsk
                  text={t('bots.imessage.prefix', 'Replies start with <code>[{{name}}]</code>.', {
                    name,
                    ...HOW_TO_ASK_ESCAPED
                  })}
                />
              </>
            )}
          </p>
          <p>
            {dedicated
              ? t(
                  'bots.imessage.loginActive',
                  'Keep {{host}} awake and {{name}}’s Mac login active.',
                  { name, host }
                )
              : t('bots.imessage.listens', 'Listens while {{host}} is awake.', { host })}
          </p>
        </div>
      </BotConnectorSection>
      <WhoCanAskInset owner={t('bots.whoCanAsk.you', 'You')} />
    </BotConnectorRowFrame>
  )
}

async function manage(
  hostId: Bot['hostId'],
  botId: string,
  generation: string,
  operation: Operation
) {
  try {
    const response = await connectorHostCall<'bots.imessage.setup', IMessageManageAnswer | null>(
      hostId,
      'bots.imessage.setup',
      { action: 'manage', botId, generation, operation },
      75000
    )
    if (!response.ok) {
      throw new Error('unavailable')
    }
    const access = response.value
    if (operation === 'allow' && access && (!access.readable || access.automation === 'denied')) {
      await window.api.developerPermissions.openSettings({
        id: access.readable ? 'automation' : 'full-disk-access'
      })
    }
  } finally {
    await imessageState.refresh(hostId)
  }
}
