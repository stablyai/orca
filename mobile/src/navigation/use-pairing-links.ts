import { useEffect } from 'react'
import { useNavigationContainerRef, useRouter } from 'expo-router'
import * as Linking from 'expo-linking'
import { parseConnectorLinkUrl } from '../../../src/shared/connectors/connector-return-link-url'
import { phoneAccount } from '../account/phone-account'
import { extractPairingCodeFromUrl } from '../pairing/pairing'
import { consumeInitialLaunchIntent } from './initial-launch-intent'
import { parseBotLinkTarget } from '../bots/links/bot-link-target'
import { publishBotLink } from '../bots/links/pending-bot-link'
import { deliverConnectorReturn } from '../bots/connectors/connector-return-link'
import { forwardConnectorReturnToShell } from '../mobile-web-shell/session/shell-connector-returns'

export function usePairingLinks(): void {
  const router = useRouter()
  const container = useNavigationContainerRef()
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
        // Replace, so a sheet open on the screen closes with it and pairing again never stacks the same computer twice.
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
        // Back returns to the computer's page the link was tapped on. The app's own screens close first: a sheet
        // open on one is a native modal that would cover the bot.
        const currentRoute = (): { name: string } | undefined => container.getCurrentRoute()
        const over = container.isReady() ? currentRoute()?.name : undefined
        if (!/^\[hostId\]\/(?!edit$)/.test(over ?? '')) {
          router.dismissTo('/')
        }
        publishBotLink(botLink)
      }
    }

    // Android can hand over the link that reopens a closed app before JS runs; only this still has it.
    const openedBy = Linking.getLinkingURL()
    if (openedBy) {
      takeSignInReturn(openedBy)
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
  }, [container, router])
}
