// The Composio Connect card on the phone: Connect opens the app's sign-in at Composio in the browser while
// the host waits for it, so the card ticks over on return. An app Composio can't sign in to yet shows the
// owner's one-time setup in Composio, then Check again.
import { useCallback, useEffect, useState } from 'react'
import { Image, View } from 'react-native'
import {
  COMPOSIO_PAGES,
  composioAppGuideUrl,
  composioLogoUrl
} from '../../../../../../src/shared/composio/composio-apps'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { CHAT_CARD_ICON } from '../kit/mobile-native-chat-card-layout'
import { MobileNativeChatCard, mobileNativeChatSavedForLater } from '../kit/MobileNativeChatCard'
import { useMobileNativeChatDetailsSheet } from '../kit/MobileNativeChatDetailsSheet'
import { NOTIFICATION_MARK } from '../kit/MobileNativeChatNotificationRow'
import { TRANSCRIPT_GLYPH_SLOT } from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import {
  composioAppRead,
  composioCancelConnect,
  composioConnect
} from './mobile-composio-operations'
import { dropMobileComposioPending, rereadMobileComposio } from './mobile-composio-store'
import {
  MobileComposioCardLink,
  useComposioCall,
  type MobileComposioScope
} from './MobileComposioCardParts'
import { MobileGoogleSetupNotes } from './MobileGoogleSetupCardParts'
import { MobileSetupSheet } from './MobileGoogleSetupSheet'

type SignInCheck = { signIn: string | null; checking: boolean; again: boolean }

/** How the app signs in at Composio now; `check(true)` is the owner's Check again. */
function useAppSignIn(scope: MobileComposioScope, slug: string | undefined, keyReady: boolean) {
  const { client, card } = scope
  const [state, setState] = useState<SignInCheck>({ signIn: null, checking: false, again: false })
  const check = useCallback(
    (again: boolean) => {
      if (!slug) {
        return
      }
      setState((before) => ({ ...before, checking: true }))
      void composioAppRead
        .request(client, { botId: card.botId, app: slug })
        .then((response) => composioAppRead.interpret(response))
        .then(
          (app) => setState({ signIn: app.signIn, checking: false, again }),
          // Unread, the card offers Connect; Composio's answer to it says what's missing.
          () => setState({ signIn: null, checking: false, again })
        )
    },
    [client, card.botId, slug]
  )
  useEffect(() => {
    if (keyReady) {
      check(false)
    }
  }, [keyReady, check])
  return { ...state, check }
}

export function MobileComposioConnectCard({
  scope,
  again = false
}: {
  scope: MobileComposioScope
  /** Under a connected app: a quiet Sign in again, and the card only once it is pressed. */
  again?: boolean
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const { client, hostKey, card, view, fontScale } = scope
  const { busy, error, setError, run } = useComposioCall()
  const app = card.app
  const sheet = useMobileNativeChatDetailsSheet()
  const signIn = useAppSignIn(scope, app?.slug, !again && view.status?.key === 'ok')
  if (!app) {
    return null
  }
  const connected = view.connections?.connections.some(
    (entry) => entry.app === app.slug && entry.status === 'active'
  )
  const pending = view.connections?.pending.find((entry) => entry.app === app.slug)
  const keyMissing = view.status !== null && view.status.key !== 'ok'
  const needsSetUp = signIn.signIn === 'own' && !connected && !pending && !keyMissing
  const connect = () =>
    void run(async () => {
      const { url } = composioConnect.interpret(
        await composioConnect.request(client, {
          botId: card.botId,
          app: app.slug,
          card: { name: app.name, ...(card.reason ? { reason: card.reason } : {}) }
        })
      )
      rereadMobileComposio(hostKey, card.botId)
      openExternalLink(url)
    }).then((ok) => !ok && signIn.check(false))
  if (again && !pending && !error) {
    return (
      // Under the connected line's words, past its check.
      <View style={{ paddingStart: TRANSCRIPT_GLYPH_SLOT }}>
        <MobileComposioCardLink
          label={t('bots.composio.signInAgainMenu', 'Sign in again')}
          onPress={() => !busy && connect()}
          fontScale={fontScale}
        />
      </View>
    )
  }
  const cancel = () =>
    void run(async () => {
      composioCancelConnect.interpret(
        await composioCancelConnect.request(client, { botId: card.botId, app: app.slug })
      )
      dropMobileComposioPending(hostKey, card.botId, app.slug)
      rereadMobileComposio(hostKey, card.botId)
    })
  const logo = (size: number) => (
    <Image source={{ uri: composioLogoUrl(app.slug) }} style={{ width: size, height: size }} />
  )
  const problem = error ? ({ tone: 'red', text: error } as const) : null
  const later = {
    label: mobileNativeChatSavedForLater(t, app.name),
    icon: logo(NOTIFICATION_MARK)
  }
  if (needsSetUp) {
    return (
      <>
        <MobileNativeChatCard
          step="setup"
          icon={logo(CHAT_CARD_ICON)}
          title={t('chat.botCards.composio.setUpFirst', 'Set up {{app}} in Composio', {
            app: app.name
          })}
          text={
            signIn.again && !signIn.checking
              ? t('chat.botCards.composio.notSetUpYet', 'Not set up yet')
              : t('chat.botCards.composio.setUpOnce', 'You do this once')
          }
          problem={problem}
          later={later}
          onOpen={sheet.show}
          actions={[
            {
              label: t('chat.botCards.composio.byHandOpen', 'Open Composio'),
              accessibilityLabel: t('chat.botCards.composio.openAuthConfigs', 'Open Auth Configs'),
              onPress: () => openExternalLink(COMPOSIO_PAGES.authConfigs)
            },
            {
              label: t('chat.botCards.composio.checkAgain', 'Check again'),
              pending: signIn.checking,
              onPress: () => {
                setError(null)
                signIn.check(true)
              }
            }
          ]}
          fontScale={fontScale}
        >
          <MobileGoogleSetupNotes
            notes={[
              t(
                'chat.botCards.composio.setUpMakeApp',
                'Make a developer app for {{app}}. Composio’s <b>{{app}} page</b> shows how',
                { app: app.name }
              ),
              t(
                'chat.botCards.composio.setUpAddConfig',
                'In Composio’s <b>Auth Configs</b>, add one for {{app}} with that app’s keys',
                { app: app.name }
              )
            ]}
            fontScale={fontScale}
          />
          <MobileComposioCardLink
            label={t('chat.botCards.composio.appGuide', '{{app}} page', { app: app.name })}
            hint={t('chat.botCards.composio.appGuideDoes', 'How to make the developer app')}
            onPress={() => openExternalLink(composioAppGuideUrl(app.slug))}
            fontScale={fontScale}
          />
        </MobileNativeChatCard>
        <MobileSetupSheet
          sheet={sheet}
          title={t('chat.card.moreOptions', 'More options')}
          choices={[
            {
              label: t('chat.botCards.composio.appGuide', '{{app}} page', { app: app.name }),
              detail: t('chat.botCards.composio.appGuideDoes', 'How to make the developer app'),
              onPress: () => openExternalLink(composioAppGuideUrl(app.slug)),
              afterClose: true
            }
          ]}
        />
      </>
    )
  }
  return (
    <MobileNativeChatCard
      icon={logo(CHAT_CARD_ICON)}
      title={t('chat.botCards.composio.connectTitle', 'Connect {{app}}', { app: app.name })}
      text={
        pending
          ? t('chat.botCards.composio.finishInBrowser', 'Finish in your browser')
          : keyMissing
            ? t('chat.botCards.composio.keyFirst', 'Add your Composio key first.')
            : t('chat.botCards.composio.connectKept', 'Composio keeps the sign-in, not Orca.')
      }
      problem={problem}
      // Folded, a cancel that was refused would go unseen.
      later={{ ...later, disabled: busy }}
      quiet={pending !== undefined}
      actions={
        pending
          ? [
              {
                label: t('chat.botCards.composio.openAgain', 'Open again'),
                disabled: busy,
                onPress: () => openExternalLink(pending.url)
              },
              {
                // Orca stops waiting; the page already open in the browser is Composio's.
                label: t('chat.botCards.composio.stopWaiting', 'Stop waiting'),
                pending: busy,
                onPress: cancel
              }
            ]
          : keyMissing
            ? []
            : [
                {
                  label: t('tasks.tasksCreateDrawers.connect', 'Connect'),
                  pending: busy,
                  disabled: view.status === null,
                  onPress: connect
                },
                error !== null && {
                  label: t('chat.botCards.composio.byHandOpen', 'Open Composio'),
                  accessibilityLabel: t(
                    'chat.botCards.composio.openAuthConfigs',
                    'Open Auth Configs'
                  ),
                  onPress: () => openExternalLink(COMPOSIO_PAGES.authConfigs)
                }
              ]
      }
      settled={
        connected && !again ? (
          <MobileNativeChatSettledLine
            icon={logo(NOTIFICATION_MARK)}
            label={t('chat.botCards.composio.capsule.connected', '{{app}} connected', {
              app: app.name
            })}
            fontScale={fontScale}
          />
        ) : null
      }
      fontScale={fontScale}
    />
  )
}
