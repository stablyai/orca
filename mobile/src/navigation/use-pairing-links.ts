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
      const currentRoute = (): { name: string } | undefined => container.getCurrentRoute()
      const over = container.isReady() ? currentRoute()?.name : undefined
      const code = extractPairingCodeFromUrl(url)
      if (code) {
        // Back returns to the screen the link opened over. Pairing screens are not one, and Home's or the launcher's
        // open sheet is a native modal that would cover the confirm screen.
        const replaces = !over || /^(index|pair(-confirm|-scan)?|new-workspace)$/.test(over)
        const open = replaces ? router.replace : router.push
        open({ pathname: '/pair-confirm', params: { code } })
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
        // The launcher's sheet is a native modal, which would cover the bot.
        if (over === 'new-workspace') {
          router.back()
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
