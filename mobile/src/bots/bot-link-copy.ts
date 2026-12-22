import type { Translate } from '../i18n/mobile-i18n'
import { formatList } from '../i18n/list-format'
import type { StructuredSessionOpenFailure } from '../../../src/shared/agent-session/view/open-structured-agent-session'
import type { AccessRequestRedemption } from '../../../src/shared/bots/bot-link-resolution'

export const BOT_LINK_UPDATE_NOTICE = 'bots-update'

export function joinHostNames(
  t: Translate,
  hostNames: readonly string[],
  intlLocale: string,
  type: 'conjunction' | 'disjunction' = 'conjunction'
): string {
  return hostNames.length > 0
    ? formatList(t, hostNames, intlLocale, { type })
    : t('bots.link.computer', 'your computer')
}

export function botLinkUpdateNeededLine(
  t: Translate,
  hostNames: readonly string[],
  intlLocale: string
): string {
  if (hostNames.length === 0) {
    return t('bots.link.updateNeededUnnamed', 'Update Orca on your computer to open this link.')
  }
  return t('bots.link.updateNeeded', 'Update Orca on {{names}} to open this link.', {
    names: joinHostNames(t, hostNames, intlLocale)
  })
}

export function botLinkUnreachableLine(
  t: Translate,
  hostNames: readonly string[],
  intlLocale: string
): string {
  if (hostNames.length === 0) {
    return t(
      'bots.link.unreachableUnnamed',
      'Couldn’t reach your computer. Make sure Orca is running there, then try again.'
    )
  }
  if (hostNames.length === 1) {
    return t(
      'bots.link.unreachableSingle',
      'Couldn’t reach {{name}}. Make sure Orca is running there, then try again.',
      { name: hostNames[0] }
    )
  }
  return t(
    'bots.link.unreachable',
    'Couldn’t reach {{names}}. Make sure Orca is running on one, then try again.',
    {
      names: joinHostNames(
        t,
        hostNames,
        intlLocale,
        intlLocale === 'en' ? 'disjunction' : 'conjunction'
      )
    }
  )
}

export function botLinkAmbiguousLine(
  t: Translate,
  hostNames: readonly string[],
  intlLocale: string
): string {
  if (hostNames.length === 0) {
    return t(
      'bots.link.ambiguousUnnamed',
      'This bot is on more than one computer. Open the chat in Orca on the one you want.'
    )
  }
  return t(
    'bots.link.ambiguous',
    'This bot is on {{names}}. Open the chat in Orca on the one you want.',
    { names: joinHostNames(t, hostNames, intlLocale) }
  )
}

export function botLinkMissingLine(t: Translate): string {
  return t('bots.link.missing', 'None of your paired computers has this bot.')
}

/** An agent's link to its tracked work, opened by someone whose computers don't have that agent. */
export function botItemLinkNotOwnerLine(t: Translate): string {
  return t(
    'bots.link.itemNotOwner',
    'This work is tracked in its owner’s Orca. Only the agent’s owner can open it.'
  )
}

export function botItemLinkMissingLine(t: Translate): string {
  return t('bots.link.itemMissing', 'That item isn’t on this computer.')
}

export function botLinkOfflineLine(t: Translate, name: string | undefined): string {
  if (name === undefined) {
    return t(
      'bots.link.offlineUnnamed',
      'Your computer is offline. Open the link again when it’s back online.'
    )
  }
  return t('bots.link.offline', '{{name}} is offline. Open the link again when it’s back online.', {
    name
  })
}

export function botLinkOpenFailureLine(
  t: Translate,
  name: string | undefined,
  failure?: StructuredSessionOpenFailure
): string {
  if (failure?.reason === 'workspace-missing') {
    return name === undefined
      ? t(
          'bots.link.workspaceUnavailableUnnamed',
          'This chat’s workspace is no longer available on your computer.'
        )
      : t(
          'bots.link.workspaceUnavailable',
          'This chat’s workspace is no longer available on {{name}}.',
          { name }
        )
  }
  if (name === undefined) {
    return t(
      'bots.link.chatOpenFailedUnnamed',
      'Your computer couldn’t open this chat. Try the link again.'
    )
  }
  return t('bots.link.chatOpenFailed', '{{name}} couldn’t open this chat. Try the link again.', {
    name
  })
}

/** Why an owner's "Review in Orca" link didn't open, in the phone's language; the desktop's keys
 *  and English (BOT_ACCESS_LINK_COPY). */
export function accessRequestRefusalLine(
  refusal: Exclude<AccessRequestRedemption, { kind: 'redeemed' | 'not-here' }>,
  t: Translate
): string {
  switch (refusal.kind) {
    case 'not-owner':
      return t(
        'bots.accessRequest.notOwner',
        'This request is for another Orca account. Sign in as the bot’s owner to review it.'
      )
    case 'expired':
      return t(
        'bots.accessRequest.expired',
        'This request was already opened or has expired. Open the bot’s settings to see what is waiting.'
      )
    case 'failed':
      return t(
        'bots.accessRequest.failed',
        'Couldn’t open this request. Check your connection, then try again.'
      )
    // A phone's host without the routes: the owner's computer can still open it.
    case 'unsupported':
      return t(
        'bots.accessRequest.unsupportedFromPhone',
        'Review this request in Orca on your computer.'
      )
  }
}
