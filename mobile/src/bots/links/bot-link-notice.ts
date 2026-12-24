import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { Translate } from '../../i18n/mobile-i18n'
import type { BotLinkComputerAnswer } from './bot-link-host-reads'
import { botLinkUnreachableLine, botLinkUpdateNeededLine, joinHostNames } from './bot-link-copy'
import { botLinkPublishGeneration } from './pending-bot-link'

/** A name to show, or undefined when blank; names never decide which computer updates. */
export function botLinkDisplayName(name: string | undefined): string | undefined {
  const trimmed = name?.trim()
  return trimmed ? trimmed : undefined
}

/** A relayed server goes by its own label; the paired computer by its profile name. */
export function botLinkComputerName(
  computer: Pick<BotLinkComputerAnswer, 'executionHost' | 'serverLabel'>,
  pairedHostName: string | undefined
): string | undefined {
  return botLinkDisplayName(
    computer.executionHost === LOCAL_EXECUTION_HOST_ID ? pairedHostName : computer.serverLabel
  )
}

/** The paired computer whose updater fixes the link, only when that computer itself is too old: it
 *  serves the link, or it runs the bot. A relayed server, named or not, is updated on its own. */
export function botLinkUpdateHostId(
  computer: Pick<BotLinkComputerAnswer, 'executionHost' | 'pairedHostId'>,
  servingHost: boolean
): string | undefined {
  return servingHost || computer.executionHost === LOCAL_EXECUTION_HOST_ID
    ? computer.pairedHostId
    : undefined
}

/** Names every computer to update; one unnamed is "your computer", several with any unnamed stay
 *  count-neutral so the dialog never names fewer computers than need the update. */
export function botLinkUpdateNoticeTitle(
  t: Translate,
  names: readonly (string | undefined)[],
  intlLocale: string
): string {
  const known = names.filter((name) => name !== undefined)
  if (known.length > 0 && known.length === names.length) {
    return t('host.updateNotice.title', 'Update Orca on {{host}}', {
      host: joinHostNames(t, known, intlLocale)
    })
  }
  return names.length === 1
    ? botLinkUpdateNeededLine(t, [], intlLocale)
    : t('bots.link.openFailed', 'Couldn’t open this link')
}

/** Names every unreachable computer; several with any unnamed are "your computers", never fewer. */
export function botLinkUnreachableNoticeLine(
  t: Translate,
  names: readonly (string | undefined)[],
  intlLocale: string
): string {
  const known = names.filter((name) => name !== undefined)
  if (known.length === names.length) {
    return botLinkUnreachableLine(t, known, intlLocale)
  }
  return names.length === 1
    ? botLinkUnreachableLine(t, [], intlLocale)
    : t(
        'bots.link.unreachableUnnamedMany',
        'Couldn’t reach your computers. Make sure Orca is running on one, then try again.'
      )
}

/** Update for this link's notice: like Pair, it stays valid after the link clears, until a newer link
 *  is published, so a press delivered late for a superseded link never opens the updater. */
export function botLinkUpdatePress(pairedHostId: string, push: (href: string) => void): () => void {
  const generation = botLinkPublishGeneration()
  return () => {
    if (botLinkPublishGeneration() === generation) {
      push(`/h/${encodeURIComponent(pairedHostId)}/edit?update=orca`)
    }
  }
}
