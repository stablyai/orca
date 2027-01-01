import { useEffect } from 'react'
import { useRouter } from 'expo-router'
import * as Linking from 'expo-linking'
import { parseConnectorLinkUrl } from '#shared/connectors/connector-return-link-url'
import { opensAfterSignIn } from '../account/computers/open-after-sign-in'
import { phoneAccount } from '../account/phone-account'
import { extractPairingCodeFromUrl } from '../pairing/pairing'
import { markLinkFollowed, takeLaunchLink } from './initial-launch-intent'
import { parseBotLinkTarget } from '../bots/links/bot-link-target'
import { publishBotLink } from '../bots/links/pending-bot-link'
import { deliverConnectorReturn } from '../bots/connectors/connector-return-link'
import { forwardConnectorReturnToShell } from '../mobile-web-shell/session/shell-connector-returns'

export function usePairingLinks(): void {
  const router = useRouter()
  useEffect(() => {
    let disposed = false
    function takeSignInReturn(url: string) {
      void phoneAccount.takeReturn(url).then((problem) => {
        if (problem && !disposed) {
          router.navigate('/sign-in')
        }
      })
    }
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
      takeSignInReturn(url)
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
        const opening = opensAfterSignIn()
        // A request for access carries a secret, so it never waits for whoever signs in.
        if (botLink.kind === 'access-request') {
          publishBotLink(botLink)
          return
        }
        void opening.then((opens) => {
          if (opens && !disposed) {
            publishBotLink(botLink)
          }
        })
      }
    }

    void Linking.getInitialURL()
      .then((url) => {
        if (url && !disposed && takeLaunchLink(url)) {
          handleUrl(url)
        }
      })
      .catch(() => {})
    const sub = Linking.addEventListener('url', ({ url }) => {
      markLinkFollowed(url)
      handleUrl(url)
    })
    return () => {
      disposed = true
      sub.remove()
    }
  }, [router])
}
