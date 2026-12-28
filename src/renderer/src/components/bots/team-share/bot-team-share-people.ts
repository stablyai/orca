// What the Share dialog draws: the Orca people the agent is shared with, and what the Add field found.
// Slack and GitHub people are Who can ask's, not the Share dialog's.
import { botAccountDisplayName } from '../../../../../shared/bots/chats/bot-home-of'
import {
  BotShareEmailSchema,
  normalizeShareEmail,
  type BotShare
} from '../../../../../shared/bots/sharing/bot-team-shares'

/** An Orca account's answer to the share: not yet, Accept, or Decline. */
export type TeamShareAnswer = 'pending' | 'accepted' | 'declined'

export type TeamSharePerson =
  | {
      kind: 'account'
      key: string
      name: string
      email: string
      /** Their answer to the share; unset reads as accepted. */
      answer?: TeamShareAnswer
    }
  | {
      kind: 'invite'
      key: string
      email: string
      /** The invite email went out; until then the person has not been told. */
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

export function teamSharePersonName(person: TeamSharePerson): string {
  return person.kind === 'invite' ? person.email : person.name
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
                : 'pending'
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
  return (shares ?? []).some((share) => share.email === email)
    ? []
    : [{ kind: 'invite', key: email, email }]
}
