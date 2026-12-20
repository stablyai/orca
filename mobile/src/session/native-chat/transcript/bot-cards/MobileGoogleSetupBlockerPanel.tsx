import { useState } from 'react'
import { View } from 'react-native'
import type {
  GoogleSetupAction,
  GoogleSetupBlocker
} from '../../../../../../src/shared/google/google-setup-blocker'
import { googleSetupActionAnswer } from '../../../../../../src/shared/google/google-setup-card-view'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import {
  MobileBotCardBlocker,
  MobileBotCardFooter,
  type MobileBotCardAction
} from './MobileBotCardParts'
import { googleStatusRead } from './mobile-bot-card-operations'
import { answerMobileGoogleSetup } from './mobile-google-setup-store'
import {
  googleAdminRequest,
  googleSetupActionText,
  googleSetupBlockerText
} from './mobile-google-setup-blocker-copy'
import {
  MobileGoogleSetupError,
  MobileGoogleSetupMuted,
  MobileGoogleSetupOnComputer,
  useMobileGoogleSetupAnswer,
  type MobileGoogleSetupScope
} from './MobileGoogleSetupCardParts'

const NO_LEAD: readonly MobileBotCardAction[] = []

/** Waits on something outside the owner; the rest failed and need them. */
const AMBER_BLOCKERS: ReadonlySet<GoogleSetupBlocker['kind']> = new Set([
  'paused',
  'needs-user',
  'other-account',
  'signed-out',
  'needs-permission',
  'api-off'
])

/** Where the setup is stuck, as the card's tinted line, and its buttons as the card's footer after
 *  `lead`. One that signs in, imports a key or opens Google Cloud is on the computer, so the phone
 *  names it in one line instead. */
export function MobileGoogleSetupBlockerPanel({
  scope,
  blocker,
  lead = NO_LEAD
}: {
  scope: MobileGoogleSetupScope
  blocker: GoogleSetupBlocker
  lead?: readonly MobileBotCardAction[]
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const clipboard = useClipboardWriter()
  const { busy, error, run } = useMobileGoogleSetupAnswer(scope)
  const [copied, setCopied] = useState(false)
  const { client, hostKey, botId, fontScale } = scope
  // What a button does from the phone: a card answer or the host's Google read; null when it's the
  // computer's (a sign-in, a key file, a Google Cloud page).
  const pressOf = (action: GoogleSetupAction): ((live: RpcClient) => Promise<void>) | null => {
    const answered = googleSetupActionAnswer(action, scope.run)
    if (answered) {
      return (live) => answerMobileGoogleSetup(live, hostKey, botId, answered.card, answered.values)
    }
    if (action.id === 'copy-for-admin') {
      return async (live) => {
        const status = googleStatusRead.interpret(await googleStatusRead.request(live, {}))
        if (status.client) {
          await clipboard.writeText(googleAdminRequest(t, status.client.clientId))
          setCopied(true)
        }
      }
    }
    if (action.id === 'check-again') {
      // Asks Google again; once it answers, the bot hears and runs done again.
      return async (live) => {
        googleStatusRead.interpret(await googleStatusRead.request(live, { check: true }))
        await answerMobileGoogleSetup(live, hostKey, botId, 'step', ['resume'])
      }
    }
    return null
  }
  const pressed = blocker.actions.map((action) => ({ action, press: pressOf(action) }))
  const shown = pressed.filter((entry) => entry.press !== null)
  const elsewhere = pressed.find((entry) => entry.press === null)?.action
  return (
    <>
      <View style={styles.panel}>
        <MobileBotCardBlocker
          tone={AMBER_BLOCKERS.has(blocker.kind) ? 'amber' : 'red'}
          text={googleSetupBlockerText(t, locale, blocker)}
          fontScale={fontScale}
        />
        {error ? <MobileGoogleSetupError text={error} fontScale={fontScale} /> : null}
        {copied ? (
          <MobileGoogleSetupMuted
            text={t('chat.botCards.google.copied', 'Copied. Send it to your Google admin.')}
            fontScale={fontScale}
          />
        ) : null}
        {elsewhere ? (
          <MobileGoogleSetupOnComputer
            text={t(
              'chat.botCards.google.action.onComputer',
              'For “{{action}}”, use Orca on your computer.',
              { action: googleSetupActionText(t, locale, elsewhere) }
            )}
            fontScale={fontScale}
          />
        ) : null}
      </View>
      <MobileBotCardFooter
        actions={[
          ...lead,
          ...shown.map(({ action, press }) => ({
            label: googleSetupActionText(t, locale, action),
            disabled: busy,
            onPress: () => void run(async () => (client && press ? press(client) : undefined))
          }))
        ]}
        fontScale={fontScale}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  panel: { marginTop: 10, gap: spacing.sm }
}))
