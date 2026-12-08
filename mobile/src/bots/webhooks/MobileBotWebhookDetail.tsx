// One hook as a page: the desktop's HookDetail fields and Recent calls, with its action bar moved into ⋯.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import { Ellipsis, KeyRound, Pause, Play, RefreshCw, Send, Trash2 } from 'lucide-react-native'
import { webhookStatusFact } from '../../../../src/shared/bots/webhook-card-view'
import { ListGroup, ListRow as SettingsListRow } from '../../components/list/ListGroup'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Menu } from '../../ui/components/Menu'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useNow } from '../../hooks/use-now'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { HostUpdateNotice, useHostUpdateToast } from '../../host-update-notice/HostUpdateNotice'
import { mobileWebhookStatus } from '../../session/native-chat/transcript/bot-cards/MobileBotWebhookCard'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotTextButton } from '../MobileBotTextButton'
import {
  webhookCallLine,
  webhookChecks,
  webhookErrorMessage,
  webhookOnlyWhen,
  webhookStarts
} from './mobile-webhook-copy'
import type { PhoneWebhook, PhoneWebhookCall } from './mobile-webhook-operations'
import { usePhoneWebhookCalls } from './use-phone-webhooks'
import { copyPhoneWebhookUrl } from './mobile-webhook-url-copy'
import { visibleWithOverflow } from '../../../../src/shared/list-overflow'

const URL_KEY_MASK = '••••••••'
// Closed lists show this many; Show all reveals the rest the host returned.
const SHOWN_CALLS = 5

type DetailProps = {
  client: RpcClient | null
  hook: PhoneWebhook
  botName: string
  version: number
  banner: ReactNode
  /** Why the host can't act on the hook now, if it can't. */
  hostLine: string | null
  /** The bot's computer is too old for its hooks: the update notice in the line's place. */
  hostNeedsUpdate: boolean
  ready: boolean
  busy: boolean
  showToast: (message: string) => void
  onAskInChat: ((draft: string) => void) | null
  onBack: () => void
  onOpen: (step: 'delete' | 'rotate' | 'secret') => void
  onPause: () => void
  onSample: () => void
}

export function MobileBotWebhookDetail(props: DetailProps) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const now = useNow(30_000)
  const { hook, ready, busy } = props
  const clipboard = useClipboardWriter()
  const hostUpdate = useHostUpdateToast()
  const [copying, setCopying] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuAnchor = useRef<HostInstance>(null)
  const paused = hook.state === 'paused'
  // The shown URL is masked; Copy fetches the key-bearing one and never shows it.
  // A reveal answering after the page closed or the key rotated copies nothing.
  const keyScope = useRef(0)
  useEffect(() => {
    keyScope.current += 1
    return () => {
      keyScope.current += 1
    }
  }, [hook.hookId, hook.keyGeneration])
  const copyUrl = async () => {
    if (!props.client) {
      return
    }
    setCopying(true)
    const scope = keyScope.current
    try {
      const copied = await copyPhoneWebhookUrl(
        props.client,
        hook.hookId,
        clipboard,
        () => scope === keyScope.current
      )
      if (copied.kind === 'refused') {
        props.showToast(webhookErrorMessage(copied.code, props.botName, t, hostUpdate.message))
      } else if (copied.kind === 'copied') {
        props.showToast(t('bots.webhooks.copiedUrl', 'URL copied'))
      }
    } catch {
      props.showToast(t('bots.webhooks.copyFailed', 'Couldn’t copy. Try again.'))
    } finally {
      setCopying(false)
    }
  }
  const pauseLabel = paused
    ? t('bots.webhooks.resume', 'Resume')
    : t('bots.webhooks.pause', 'Pause')
  const { pick } = hook.filters
  return (
    <>
      <SheetHeader
        title={hook.automationName}
        subtitle={mobileWebhookStatus(webhookStatusFact(hook), now, t)}
        onBack={{ label: t('bots.webhooks.back', 'Back to Webhooks'), onPress: props.onBack }}
        trailingButtons={
          <View ref={menuAnchor} collapsable={false}>
            <IconButton
              icon={Ellipsis}
              accessibilityLabel={t('bots.webhooks.more', 'More actions')}
              onPress={() => setMenuOpen(true)}
            />
          </View>
        }
      />
      {props.banner}
      {props.hostNeedsUpdate ? (
        <ListGroup>
          <HostUpdateNotice
            variant="row"
            feature={t('bots.webhooks.needsNewerOrca', 'Webhooks need a newer version.')}
          />
        </ListGroup>
      ) : props.hostLine ? (
        <SettingsNote>{props.hostLine}</SettingsNote>
      ) : null}
      {hook.state === 'orphaned' ? (
        <SettingsNote>
          {t(
            'bots.webhooks.orphanedNote',
            '{{bot}}’s Orca no longer lists this automation, so calls aren’t run.',
            { bot: props.botName }
          )}
        </SettingsNote>
      ) : null}
      <SettingsSection>
        <SettingsListRow
          title={t('bots.webhooks.url', 'URL')}
          subtitle={`${hook.url}/${URL_KEY_MASK}`}
          subtitleMono
          accessory={
            <MobileBotTextButton
              label={t('bots.webhooks.copy', 'Copy')}
              accessibilityLabel={t('bots.webhooks.copyUrl', 'Copy URL')}
              disabled={!ready || copying}
              onPress={() => void copyUrl()}
            />
          }
        />
        <SettingsListRow
          title={t('bots.webhooks.checksLabel', 'Checks')}
          subtitle={webhookChecks(hook.adapter, t)}
        />
        <SettingsListRow
          title={t('bots.webhooks.starts', 'Starts')}
          subtitle={webhookStarts(hook, t)}
        />
        <SettingsListRow
          title={t('bots.webhooks.onlyWhen', 'Only when')}
          subtitle={webhookOnlyWhen(hook.filters, t, intlLocale)}
          subtitleLines={4}
          accessory={
            props.onAskInChat ? (
              <MobileBotTextButton
                label={t('bots.webhooks.editInChat', 'Edit in chat')}
                onPress={() =>
                  props.onAskInChat?.(
                    t('bots.webhooks.editDraft', 'Change when “{{automation}}” runs: ', {
                      automation: hook.automationName
                    })
                  )
                }
              />
            ) : undefined
          }
        />
        {pick && pick.length > 0 ? (
          <SettingsListRow
            title={t('bots.webhooks.quotes', 'Quotes')}
            subtitle={pick.join(', ')}
            subtitleMono
          />
        ) : null}
      </SettingsSection>
      {paused ? (
        <View className="pt-6">
          <Button
            label={pauseLabel}
            icon={Play}
            size="lg"
            disabled={!ready}
            loading={busy}
            onPress={props.onPause}
          />
        </View>
      ) : null}
      <RecentCalls
        client={props.client}
        hook={hook}
        botName={props.botName}
        version={props.version}
      />
      <Menu
        visible={menuOpen}
        anchorRef={menuAnchor}
        onClose={() => setMenuOpen(false)}
        groups={[
          [
            {
              label: t('bots.webhooks.sample.send', 'Send a sample call'),
              icon: Send,
              hint: t('bots.webhooks.sample.note', 'A sample starts a real run.'),
              disabled: !ready || busy || hook.state !== 'live',
              onPress: props.onSample
            },
            {
              label: pauseLabel,
              icon: paused ? Play : Pause,
              disabled: !ready || busy || hook.state === 'orphaned',
              onPress: props.onPause
            },
            {
              label: t('bots.webhooks.rotate.open', 'Rotate key…'),
              icon: RefreshCw,
              disabled: !ready,
              onPress: () => props.onOpen('rotate')
            },
            {
              label: hook.adapter
                ? t('bots.webhooks.secret.changeOpen', 'Change signing secret…')
                : t('bots.webhooks.secret.add', 'Add signing secret…'),
              icon: KeyRound,
              disabled: !ready,
              onPress: () => props.onOpen('secret')
            }
          ],
          [
            {
              label: t('bots.webhooks.delete.open', 'Delete hook…'),
              icon: Trash2,
              destructive: true,
              disabled: !ready || busy,
              onPress: () => props.onOpen('delete')
            }
          ]
        ]}
      />
    </>
  )
}

function callTime(row: PhoneWebhookCall, intlLocale: string): string {
  const at = row.kind === 'call' ? row.receivedAt : row.minute
  const format = new Intl.DateTimeFormat(intlLocale, { hour: 'numeric', minute: '2-digit' })
  return format.format(at)
}

/** Recent calls: the cloud's verdict for each call, then what the bot's computer did with it. */
function RecentCalls(props: {
  client: RpcClient | null
  hook: PhoneWebhook
  botName: string
  version: number
}) {
  const t = useMobileTranslation()
  const hostUpdate = useHostUpdateToast()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const read = usePhoneWebhookCalls(props.client, props.hook.hookId, props.version)
  const [showAll, setShowAll] = useState(false)
  const calls = read.status === 'ready' ? read.value : []
  const collapsed = visibleWithOverflow(calls, SHOWN_CALLS)
  const shown = showAll ? calls : collapsed.visible
  return (
    <>
      <View className="flex-row items-center gap-2 px-4 pt-6 pb-2">
        <Text
          variant="footnote"
          tone="muted"
          accessibilityRole="header"
          numberOfLines={1}
          className="flex-1"
        >
          {t('bots.webhooks.recentCalls', 'Recent calls')}
        </Text>
        {collapsed.hiddenCount > 0 ? (
          <MobileBotTextButton
            label={
              showAll
                ? t('bots.webhooks.showFewer', 'Show fewer')
                : t('bots.webhooks.showAll', 'Show all')
            }
            onPress={() => setShowAll((value) => !value)}
          />
        ) : null}
      </View>
      {read.status === 'failed' ? (
        <SettingsNote>
          {webhookErrorMessage(read.error, props.botName, t, hostUpdate.message)}
        </SettingsNote>
      ) : read.status === 'ready' && calls.length === 0 ? (
        <SettingsNote>{t('bots.webhooks.noCalls', 'No calls yet.')}</SettingsNote>
      ) : shown.length > 0 ? (
        // Its own header above: the section's pt-6 is taken back.
        <ListSection className="-mx-4 -mt-6">
          {shown.map((row) => {
            const line = webhookCallLine(row, props.botName, props.hook.resultsTo, t)
            return (
              <ListRow
                key={row.kind === 'call' ? row.callId : `${row.kind}:${row.minute}`}
                title={line.label}
                subtitle={line.detail || undefined}
                subtitleLines={1}
                value={callTime(row, intlLocale)}
              />
            )
          })}
        </ListSection>
      ) : null}
    </>
  )
}
