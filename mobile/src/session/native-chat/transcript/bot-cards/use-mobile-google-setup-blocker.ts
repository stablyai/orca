// Where a Google setup is stuck, as the parts of a card: what's wrong, and its buttons. An action that
// needs the computer (a key file, a Google Cloud page) has no button; the card says to do it there.
import { useState } from 'react'
import type {
  GoogleSetupAction,
  GoogleSetupBlocker
} from '../../../../../../src/shared/google/google-setup-blocker'
import { googleSetupActionAnswer } from '../../../../../../src/shared/google/google-setup-card-view'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { MobileNativeChatCardProblem } from '../kit/MobileNativeChatCard'
import type { MobileNativeChatCardAction } from '../kit/MobileNativeChatCardButton'
import { googleStatusRead } from './mobile-bot-card-operations'
import { answerMobileGoogleSetup } from './mobile-google-setup-store'
import {
  googleAdminRequest,
  googleSetupActionText,
  googleSetupBlockerText
} from './mobile-google-setup-blocker-copy'
import {
  useMobileGoogleSetupAnswer,
  type MobileGoogleSetupScope
} from './MobileGoogleSetupCardParts'

/** Waits on something outside the owner; the rest failed and need them. */
const AMBER_BLOCKERS: ReadonlySet<GoogleSetupBlocker['kind']> = new Set([
  'paused',
  'needs-user',
  'other-account',
  'signed-out',
  'needs-permission',
  'api-off'
])

export type MobileGoogleSetupStuck = {
  /** Where it is stuck, or why the last press was refused. */
  problem: MobileNativeChatCardProblem
  /** The last press was refused. */
  refused: boolean
  note: string | null
  actions: MobileNativeChatCardAction[]
  busy: boolean
  /** Does an action from here, or null when only the computer can. */
  pressOf: (action: GoogleSetupAction) => (() => void) | null
}

export function useMobileGoogleSetupBlocker(
  scope: MobileGoogleSetupScope,
  blocker: GoogleSetupBlocker | null,
  /** Opens this phone's Google sign-in, on a host that takes one. */
  signIn: (() => void) | null = null
): MobileGoogleSetupStuck | null {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const clipboard = useClipboardWriter()
  const { busy, error, run } = useMobileGoogleSetupAnswer(scope)
  const [copiedFor, setCopiedFor] = useState<GoogleSetupBlocker['kind'] | null>(null)
  if (!blocker) {
    return null
  }
  const { client, hostKey, botId } = scope
  const pressOf = (action: GoogleSetupAction): (() => void) | null => {
    if (
      action.id === 'sign-in-again' &&
      signIn &&
      (action.email ?? scope.run.account) === scope.run.account
    ) {
      return signIn
    }
    const call = (work: (live: RpcClient) => Promise<void>) => () =>
      void run(async () => (client ? work(client) : undefined))
    const answered = googleSetupActionAnswer(action, scope.run)
    if (answered) {
      return call((live) =>
        answerMobileGoogleSetup(live, hostKey, botId, answered.card, answered.values, scope.run)
      )
    }
    if (action.id === 'copy-for-admin') {
      return call(async (live) => {
        const status = googleStatusRead.interpret(await googleStatusRead.request(live, {}))
        if (status.client) {
          await clipboard.writeText(googleAdminRequest(t, status.client.clientId))
          setCopiedFor(blocker.kind)
        }
      })
    }
    if (action.id === 'check-again') {
      // Asks Google again; once it answers, the bot hears and runs done again.
      return call(async (live) => {
        googleStatusRead.interpret(await googleStatusRead.request(live, { check: true }))
        await answerMobileGoogleSetup(live, hostKey, botId, 'step', ['resume'], scope.run.id)
      })
    }
    return null
  }
  const pressed = blocker.actions.map((action) => ({ action, press: pressOf(action) }))
  const elsewhere = pressed.find((entry) => entry.press === null)?.action
  return {
    busy,
    refused: error !== null,
    pressOf,
    problem: error
      ? { tone: 'red', text: error }
      : {
          tone: AMBER_BLOCKERS.has(blocker.kind) ? 'amber' : 'red',
          text: googleSetupBlockerText(t, locale, blocker)
        },
    note:
      copiedFor === blocker.kind
        ? t('chat.botCards.google.copied', 'Copied. Send it to your Google admin.')
        : elsewhere
          ? t('chat.botCards.google.action.orOnComputer', '{{action}} in Orca on your computer', {
              action: googleSetupActionText(t, locale, elsewhere)
            })
          : null,
    actions: pressed.flatMap(({ action, press }) =>
      press
        ? [{ label: googleSetupActionText(t, locale, action), disabled: busy, onPress: press }]
        : []
    )
  }
}
