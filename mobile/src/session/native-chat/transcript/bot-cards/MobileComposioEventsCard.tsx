// The card that sends a Composio trigger's events to one of the bot's webhooks, as the desktop's
// ComposioEventsCard: one tap when the project sends its events nowhere yet, Replace when they go
// somewhere else, or by-hand steps (copy the address, paste it in Composio, Done).
import { useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { Webhook } from 'lucide-react-native'
import { COMPOSIO_PAGES } from '../../../../../../src/shared/composio/composio-apps'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'
import { startHostBotRefresh } from '../../../../bots/core/host-bot-refresh'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import {
  MobileNativeChatCard,
  MobileNativeChatCardNote,
  mobileNativeChatSavedForLater
} from '../kit/MobileNativeChatCard'
import { useMobileNativeChatDetailsSheet } from '../kit/MobileNativeChatDetailsSheet'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { copyPhoneWebhookUrl } from '../../../../bots/webhooks/mobile-webhook-url-copy'
import {
  composioEventsByHand,
  composioEventsStatusRead,
  composioSetUpEvents,
  type MobileComposioEventsStatus
} from './mobile-composio-operations'
import {
  MobileComposioCardLink,
  useComposioCall,
  type MobileComposioScope
} from './MobileComposioCardParts'
import { MobileGoogleSetupNotes } from './MobileGoogleSetupCardParts'
import { MobileSetupSheet } from './MobileGoogleSetupSheet'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

type EventsView =
  | { status: 'loading' }
  | ({ status: 'ready' } & MobileComposioEventsStatus)
  | { status: 'error'; message: string }

type CopyState = 'idle' | 'busy' | 'copied' | 'failed'

export function MobileComposioEventsCard({
  scope
}: {
  scope: MobileComposioScope
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const { client, card, sessionId, botName, fontScale } = scope
  const { busy, error, setError, run } = useComposioCall()
  const sheet = useMobileNativeChatDetailsSheet()
  const [view, setView] = useState<EventsView>({ status: 'loading' })
  const wantedCopy = useRef<string | null>(null)
  const [copied, setCopied] = useState<{ hook: string; state: CopyState } | null>(null)
  // The owner's pick on this phone; unpicked, an unsigned events hook means by hand was chosen before.
  const [picked, setPicked] = useState<'by-hand' | 'buttons' | null>(null)
  // Raised per read; a reply older than the last read started is dropped.
  const asked = useRef(0)
  const { hookId, trigger, botId } = card
  const slug = trigger?.slug
  useEffect(() => {
    if (!hookId || !slug) {
      return
    }
    let live = true
    let replied = false
    const read = () => {
      const ticket = ++asked.current
      void composioEventsStatusRead
        .request(client, { botId, hookId, trigger: slug })
        .then((response) => composioEventsStatusRead.interpret(response))
        .then(
          (status): EventsView => ({ status: 'ready', ...status }),
          (caught: unknown): EventsView => ({ status: 'error', message: errorMessage(caught) })
        )
        .then((next) => {
          // Each read asks Composio, so a refusal waits for the next notice rather than the poll.
          replied = true
          if (live && ticket === asked.current) {
            setView(next)
          }
        })
    }
    // The refresh reads once as it starts.
    const stop = startHostBotRefresh({
      client,
      appState: AppState,
      refresh: read,
      listed: () => replied,
      interest: () => ({ botId, kinds: ['settings', 'bot'] })
    })
    return () => {
      live = false
      stop()
    }
  }, [client, botId, hookId, slug])
  if (!hookId || !trigger) {
    return null
  }
  const reread = async () => {
    const ticket = ++asked.current
    const status = composioEventsStatusRead.interpret(
      await composioEventsStatusRead.request(client, { botId, hookId, trigger: trigger.slug })
    )
    if (ticket === asked.current) {
      setView({ status: 'ready', ...status })
    }
  }
  const setUp = (how: 'new' | 'replace' | { byHand: string }) =>
    void run(async () => {
      composioSetUpEvents.interpret(
        await composioSetUpEvents.request(client, {
          botId,
          hookId,
          trigger: trigger.slug,
          ...(trigger.config ? { config: trigger.config } : {}),
          ...(how === 'replace' ? { replace: true } : {}),
          ...(typeof how === 'object' ? { byHand: how.byHand } : {}),
          sessionId
        })
      )
      await reread()
    })
  const byHand = () =>
    void run(async () => {
      composioEventsByHand.interpret(
        await composioEventsByHand.request(client, { botId, hookId, sessionId })
      )
      await reread()
      setPicked('by-hand')
    })
  const ready = view.status === 'ready' ? view : null
  const done = ready?.target === 'ours' && ready.on
  const other = ready?.target === 'other'
  const choseByHand = picked ? picked === 'by-hand' : ready?.ingress?.signed === false
  const byHandHookId = (choseByHand && ready?.ingress?.hookId) || null
  const shownError = error ?? (view.status === 'error' ? view.message : null)
  // A link copied before the hook was made again is the old one.
  const copy = copied && copied.hook === byHandHookId ? copied.state : 'idle'
  // The address carries the hook's key, fetched on the owner's tap and never shown.
  const copyUrl = (hook: string) => {
    const settle = (state: CopyState): void =>
      setCopied((now) => (now?.hook === hook ? { hook, state } : now))
    setCopied({ hook, state: 'busy' })
    wantedCopy.current = hook
    // One asked for before the hook changed must not land on the clipboard over the new one.
    void copyPhoneWebhookUrl(client, hook, clipboard, () => wantedCopy.current === hook).then(
      (result) => settle(result.kind === 'copied' ? 'copied' : 'failed'),
      () => settle('failed')
    )
  }
  const title = t('chat.botCards.composio.eventsStart', 'Start {{bot}} on “{{trigger}}”', {
    bot: botName,
    trigger: trigger.name
  })
  const takesOver = t(
    'chat.botCards.composio.eventsTakesOver',
    'Composio sends its events to another address now. That one will stop getting them.'
  )
  const openComposio = {
    label: t('chat.botCards.composio.byHandOpen', 'Open Composio'),
    onPress: () => openExternalLink(COMPOSIO_PAGES.settings),
    afterClose: true
  }
  return (
    <>
      <MobileNativeChatCard
        step={byHandHookId ? 'by-hand' : ''}
        icon={<Webhook size={CHAT_CARD_ICON} color={colors.textPrimary} strokeWidth={2} />}
        title={title}
        text={
          byHandHookId
            ? null
            : t('chat.botCards.composio.eventsWhy', 'Composio tells {{bot}} each time.', {
                bot: botName
              })
        }
        problem={
          shownError
            ? { tone: 'red', text: shownError }
            : other
              ? { tone: 'amber', text: takesOver }
              : null
        }
        later={{ label: mobileNativeChatSavedForLater(t, `“${trigger.name}”`), disabled: busy }}
        onOpen={sheet.show}
        actions={
          byHandHookId
            ? [
                {
                  label: t('chat.botCards.composio.byHandDone', 'Done'),
                  pending: busy,
                  onPress: () => setUp({ byHand: byHandHookId })
                },
                {
                  label:
                    copy === 'copied'
                      ? t('chat.botCards.webhook.copied', 'Copied')
                      : copy === 'failed'
                        ? t('chat.botCards.webhook.copyFailed', 'Retry copy')
                        : t('chat.card.copyLink', 'Copy link'),
                  disabled: copy === 'busy',
                  onPress: () => copyUrl(byHandHookId)
                }
              ]
            : [
                {
                  label: other
                    ? t('chat.botCards.composio.replaceShort', 'Replace')
                    : t('chat.botCards.composio.setUpShort', 'Set up'),
                  accessibilityLabel: other
                    ? t('chat.botCards.composio.eventsReplace', 'Replace and set up')
                    : undefined,
                  pending: busy,
                  disabled: view.status === 'loading',
                  onPress: () => setUp(other ? 'replace' : 'new')
                }
              ]
        }
        settled={
          done ? (
            <MobileNativeChatSettledLine
              label={t(
                'chat.botCards.composio.capsule.eventsDone',
                'Composio calls {{bot}} on {{trigger}}',
                { bot: botName, trigger: trigger.name }
              )}
              fontScale={fontScale}
            />
          ) : null
        }
        fontScale={fontScale}
      >
        {shownError && other ? (
          // An error takes the line above; this still holds.
          <MobileNativeChatCardNote fontScale={fontScale}>{takesOver}</MobileNativeChatCardNote>
        ) : null}
        {byHandHookId ? (
          <MobileGoogleSetupNotes
            notes={[
              t('chat.botCards.composio.byHandCopyLink', 'Tap <b>Copy link</b>'),
              t(
                'chat.botCards.composio.byHandPasteUrl',
                'In Composio’s settings, paste it under <b>Webhooks</b>'
              ),
              t('chat.botCards.composio.byHandFinish', 'Come back and tap <b>Done</b>')
            ]}
            fontScale={fontScale}
          />
        ) : null}
        <MobileComposioCardLink
          label={t('chat.card.moreOptions', 'More options')}
          onPress={sheet.show}
          fontScale={fontScale}
        />
      </MobileNativeChatCard>
      <MobileSetupSheet
        sheet={sheet}
        title={t('chat.card.moreOptions', 'More options')}
        choices={
          byHandHookId
            ? [
                openComposio,
                {
                  label: t('chat.botCards.composio.eventsUseButtons', 'Let Orca set it up'),
                  onPress: () => {
                    setError(null)
                    setPicked('buttons')
                  }
                }
              ]
            : [
                {
                  label: t('chat.botCards.composio.setUpByHand', 'Set it up by hand'),
                  disabled: busy,
                  onPress: byHand
                },
                openComposio
              ]
        }
      />
    </>
  )
}
