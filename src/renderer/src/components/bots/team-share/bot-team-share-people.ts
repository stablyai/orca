// What the Share dialog draws: the Orca people the agent is shared with, and what the Add field found.
// Slack and GitHub people are Who can ask's, not the Share dialog's.
import { listedOwnLevel, type TeamSharePerson } from '#shared/bots/sharing/bot-share-people'
import type { useTranslate } from '@/i18n/use-translate'
import { foldSearchText } from '#shared/locale-lowercase-index'
import type { BotShareLevel } from '#shared/bots/sharing/bot-share-role'
import { teamAccessNow, type BotTeamEveryoneView } from '#shared/bots/sharing/bot-team-everyone'
import {
  BotShareEmailSchema,
  normalizeShareEmail,
  type BotShare
} from '#shared/bots/sharing/bot-team-shares'

/** What a row's menu does. */
export type TeamSharePersonActions = {
  /** The owner's alone, and absent while the agent's computer knows no levels. */
  onSetLevel?: (person: TeamSharePerson, level: BotShareLevel) => void
  /** The agent's computer knows levels, so each row says its own; only the owner also sets them. */
  showsLevels: boolean
  /** Share ids whose level is being saved. */
  savingLevels: ReadonlySet<string>
  onRemove: (person: TeamSharePerson) => void
  onResend: (person: TeamSharePerson) => void
  /** A declined account's row alone offers it. */
  onShareAgain: (person: Extract<TeamSharePerson, { kind: 'account' }>) => void
}

/** What the Add field offers: an invite for a typed email; the host links it to their Orca account. */
export type TeamShareSuggestion = { kind: 'invite'; key: string; email: string }

export type TeamShareOwner = {
  name: string
  email: string
  /** An Admin looks at the list, not the owner. */
  notYou?: true
}

/** An invite, or an account not in yet whose invite email never went out. */
export function teamShareResendable(person: TeamSharePerson): boolean {
  return (
    !person.blocked &&
    (person.kind === 'invite' || (person.answer === 'pending' && person.emailed === false))
  )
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

export function shareLevelName(t: ReturnType<typeof useTranslate>, level: BotShareLevel): string {
  return level === 'admin'
    ? t('bots.teamShare.level.admin', 'Admin')
    : t('bots.teamShare.member', 'Member')
}

/** What a row says somebody may do; nothing for one who declined. */
export function teamSharePersonRole(
  person: TeamSharePerson,
  t: ReturnType<typeof useTranslate>
): string {
  if (person.blocked) {
    return t('bots.teamShare.blocked', 'Blocked by your team')
  }
  return person.kind === 'account' && person.answer === 'declined'
    ? ''
    : shareLevelName(t, person.level ?? 'member')
}

export function teamSharePersonName(person: TeamSharePerson): string {
  return person.kind === 'invite' ? person.email : person.name
}

/** A name with the email that tells two people of one name apart, where the line under it is not read. */
export function nameWithEmail(name: string, email: string): string {
  return email ? `${name} (${email})` : name
}

/** Somebody's name on a list; with the email where two people on it have one name. */
export function teamSharePersonLabel(
  person: TeamSharePerson,
  people: readonly TeamSharePerson[]
): string {
  const name = teamSharePersonName(person)
  const same = foldSearchText(name)
  return name !== person.email &&
    people.filter((other) => foldSearchText(teamSharePersonName(other)) === same).length > 1
    ? nameWithEmail(name, person.email)
    : name
}

/** Who added somebody; with the email where somebody else here has the same name. */
export function addedByLabel(
  { name, email }: NonNullable<TeamSharePerson['addedBy']>,
  people: readonly TeamSharePerson[],
  owner: TeamShareOwner | null
): string {
  const same = foldSearchText(name)
  const others = [
    ...(owner ? [owner] : []),
    ...people.map((person) => ({ name: teamSharePersonName(person), email: person.email })),
    ...people.flatMap(({ addedBy }) => addedBy ?? [])
  ]
  return name !== email &&
    others.some((other) => other.email !== email && foldSearchText(other.name) === same)
    ? nameWithEmail(name, email)
    : name
}

/** What the Add field offers: an invite for a typed email not on the list yet, else no match. */
export function teamShareSuggestions(
  query: string,
  shares: readonly BotShare[] | undefined,
  byAdmin = false
): TeamShareSuggestion[] | null {
  const email = normalizeShareEmail(query)
  if (email === '') {
    return null
  }
  if (!BotShareEmailSchema.safeParse(email).success) {
    return []
  }
  // Who has it through the team can still be given their own level, by the owner.
  return (shares ?? []).some((share) => share.email === email && (byAdmin || listedOwnLevel(share)))
    ? []
    : [{ kind: 'invite', key: email, email }]
}
