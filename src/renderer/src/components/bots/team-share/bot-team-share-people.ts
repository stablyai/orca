// What the Share dialog draws: the Orca people the agent is shared with, and what the Add field found.
// Slack and GitHub people are Who can ask's, not the Share dialog's.
import { botAccountDisplayName } from '#shared/bots/chats/bot-home-of'
import type { useTranslate } from '@/i18n/use-translate'
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import { teamAccessNow, type BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import {
  BotShareEmailSchema,
  botShareUnemailed,
  normalizeShareEmail,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'

/** An Orca account's answer to the share: not yet, Accept, or Decline. */
type TeamShareAnswer = 'pending' | 'accepted' | 'declined'

export type TeamSharePerson =
  | {
      kind: 'account'
      key: string
      name: string
      email: string
      /** Their answer to the share; unset reads as accepted. */
      answer?: TeamShareAnswer
      /** Its invite email never went out, so Resend still sends it. */
      emailed?: false
    }
  | {
      kind: 'invite'
      key: string
      email: string
      /** The invite email went out; else only Resend sends it. */
      emailed: boolean
    }

/** What the Add field offers: an invite for a typed email; the host links it to their Orca account. */
export type TeamShareSuggestion = { kind: 'invite'; key: string; email: string }

export type TeamShareOwner = {
  name: string
  email: string
}

/** Asked and not in yet, or declined: nothing to take back, so removing them needs no confirm. */
export function teamSharePersonWaiting(person: TeamSharePerson): boolean {
  return person.kind === 'invite' || (person.answer ?? 'accepted') !== 'accepted'
}

/** An invite, or an account not in yet whose invite email never went out. */
export function teamShareResendable(person: TeamSharePerson): boolean {
  return person.kind === 'invite' || (person.answer === 'pending' && person.emailed === false)
}

/** Where someone not in yet stands, the same on every list of people. */
export function teamShareWaitingStatus(
  person: TeamSharePerson,
  t: ReturnType<typeof useTranslate>
): string {
  if (person.kind === 'account' && person.answer === 'declined') {
    return t('bots.teamShare.declined', 'Declined')
  }
  return person.emailed === false
    ? t('bots.teamShare.emailNotSent', 'Email not sent')
    : t('bots.teamShare.invited', 'Invited')
}

/** With the team's switch on, who only uses the bot and who has all of it; else everybody has all. */
export function teamAccessLabel(
  shareId: string | undefined,
  everyone: BotTeamEveryoneView | null | undefined,
  t: ReturnType<typeof useTranslate>
): string {
  if (!shareId || !everyone?.on) {
    return ''
  }
  const access = teamAccessNow(everyone, shareId)
  return access === 'member'
    ? t('bots.teamShare.member', 'Member')
    : access === 'full'
      ? t('bots.teamShare.fullAccess', 'Full access')
      : ''
}

export function teamSharePersonName(person: TeamSharePerson): string {
  return person.kind === 'invite' ? person.email : person.name
}

/** A name with the email that tells two people of one name apart, where the line under it is not read. */
export function nameWithEmail(name: string, email: string): string {
  return email ? `${name} (${email})` : name
}

/** The bot's share list as rows, keyed by shareId: an account with its answer, an invite for an email. */
export function teamSharePeople(shares: readonly BotShare[] | undefined): TeamSharePerson[] {
  return (shares ?? []).map((share) =>
    share.kind === 'account'
      ? {
          kind: 'account',
          key: share.shareId,
          name: botAccountDisplayName(share) ?? share.email,
          email: share.email,
          answer:
            share.declinedAt !== undefined
              ? 'declined'
              : share.acceptedAt !== undefined
                ? 'accepted'
                : 'pending',
          ...(botShareUnemailed(share) ? { emailed: false } : {})
        }
      : {
          kind: 'invite',
          key: share.shareId,
          email: share.email,
          emailed: share.emailedAt !== undefined
        }
  )
}

/** What the Add field offers: an invite for a typed email not on the list yet, else no match. */
export function teamShareSuggestions(
  query: string,
  shares: readonly BotShare[] | undefined
): TeamShareSuggestion[] | null {
  const email = normalizeShareEmail(query)
  if (email === '') {
    return null
  }
  if (!BotShareEmailSchema.safeParse(email).success) {
    return []
  }
  // Who has it through the team can still be given full access.
  return (shares ?? []).some((share) => share.email === email && !isTeamShareId(share.shareId))
    ? []
    : [{ kind: 'invite', key: email, email }]
}
