import { useEffect } from 'react'
import { useRouter } from 'expo-router'
import * as Linking from 'expo-linking'
import { parseConnectorLinkUrl } from '../../../src/shared/connectors/connector-return-link-url'
import { phoneAccount } from '../account/phone-account'
import { signInProblemOf } from '../account/sign-in-page'
import { extractPairingCodeFromUrl } from '../pairing/pairing'
import { consumeInitialLaunchIntent } from './initial-launch-intent'
import { parseBotLinkTarget } from '../bots/links/bot-link-target'
import { publishBotLink } from '../bots/links/pending-bot-link'
import { deliverConnectorReturn } from '../bots/connectors/connector-return-link'
import { forwardConnectorReturnToShell } from '../mobile-web-shell/session/shell-connector-returns'

export function usePairingLinks(): void {
  const router = useRouter()
  useEffect(() => {
    let disposed = false
    function handleUrl(url: string) {
      if (disposed) {
        return
      }
      const code = extractPairingCodeFromUrl(url)
      if (code) {
        // Replace the camera's unmatched pair route so Back cannot reveal the router error.
        router.replace({ pathname: '/pair-confirm', params: { code } })
        return
      }
      void phoneAccount.takeReturn(url)
      const connectorLink = parseConnectorLinkUrl(url)
      if (connectorLink) {
        if (!deliverConnectorReturn(connectorLink)) {
          forwardConnectorReturnToShell(connectorLink)
        }
        return
      }
      const botLink = parseBotLinkTarget(url)
      if (botLink) {
        // Return to Home; the bot opens from there once a host claims it.
        router.dismissTo('/')
        publishBotLink(botLink)
      }
    }

    // Android can hand over the link that reopens a closed app before JS runs; only this still has it.
    const openedBy = Linking.getLinkingURL()
    if (openedBy) {
      void phoneAccount.takeReturn(openedBy).then((result) => {
        if (result && !disposed && signInProblemOf(result)) {
          router.push('/sign-in')
        }
      })
    }
    const intent = consumeInitialLaunchIntent('pairing-link')
    if (intent) {
      void Linking.getInitialURL()
        .then((url) => {
          if (url && !intent.discarded) {
            handleUrl(url)
          }
        })
        .catch(() => {})
    }
    const sub = Linking.addEventListener('url', ({ url }) => handleUrl(url))
    return () => {
      disposed = true
      sub.remove()
    }
  }, [router])
}
