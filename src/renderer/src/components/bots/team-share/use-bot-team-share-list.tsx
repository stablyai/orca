// The one owner of an agent's people list, for the Share dialog and Settings › Sharing alike: picks
// wait as chips until Share adds them through its host, which emails each invite as its signed-in
// account (the owner row); removes and re-sends too. Only Orca people: Slack and GitHub people are
// each connector's Who can ask.
import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import type { Bot } from '../../../../../shared/bot-types'
import { botErrorMessage } from '../bot-presentation'
import {
  teamSharePeople,
  teamShareSuggestions,
  teamSharePersonName,
  type TeamShareOwner,
  type TeamSharePerson,
  type TeamShareSuggestion
} from './bot-team-share-people'
import { addBotTeamShare, resendBotTeamShare } from './bot-team-share-rpc'
import { useRemoveTeammateAccess, type TeammateAccessRemoval } from './use-remove-teammate-access'

export type BotTeamShareList = {
  /** The account the agent's host is signed in as; null while it isn't. */
  owner: TeamShareOwner | null
  people: readonly TeamSharePerson[]
  query: string
  onQueryChange: (query: string) => void
  /** What the field found for `query`; null while it is empty. */
  suggestions: readonly TeamShareSuggestion[] | null
  /** Picked in the field, not saved until Share. */
  staged: readonly TeamShareSuggestion[]
  onStage: (suggestion: TeamShareSuggestion) => void
  onUnstage: (suggestion: TeamShareSuggestion) => void
  /** Saves the picks; resolves true once they were added, false (picks kept) if it failed. */
  onShare: () => Promise<boolean>
  /** Share is saving; its buttons wait until it settles. */
  sharing: boolean
  onCancelStaged: () => void
  /** Asks in the app's confirm unless skipped, then removes. */
  onRemove: (person: TeamSharePerson) => void
  removal: TeammateAccessRemoval
  onResend: (person: Extract<TeamSharePerson, { kind: 'invite' }>) => void
  /** A declined person, asked again under a new share id. */
  onShareAgain: (person: Extract<TeamSharePerson, { kind: 'account' }>) => void
  /** Someone besides the owner has access or an invite. */
  othersListed: boolean
}

export function useBotTeamShareList(bot: Bot): BotTeamShareList {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [staged, setStaged] = useState<TeamShareSuggestion[]>([])
  const [sharing, setSharing] = useState(false)
  const account = useBotHostOrcaAccount(bot.hostId)
  const removal = useRemoveTeammateAccess(bot)
  const owner =
    account?.state === 'signed-in' && account.email
      ? { name: account.displayName ?? account.email, email: account.email }
      : null
  const failed = (error: unknown) => toast.error(botErrorMessage(error))
  const stagedKeys = new Set(staged.map((suggestion) => suggestion.key))
  const suggestions =
    teamShareSuggestions(query, bot.shares)?.filter(
      (suggestion) => !stagedKeys.has(suggestion.key)
    ) ?? null
  const share = async (): Promise<boolean> => {
    setSharing(true)
    const saved = await addBotTeamShare(
      bot,
      staged.map((suggestion) => suggestion.email)
    ).then(
      () => true,
      (error: unknown) => {
        failed(error)
        return false
      }
    )
    if (saved) {
      setStaged([])
    }
    setSharing(false)
    return saved
  }
  const people = teamSharePeople(bot.shares)
  return {
    owner,
    people,
    othersListed: people.length > 0,
    query,
    onQueryChange: setQuery,
    suggestions,
    staged,
    onStage: (suggestion) => {
      setQuery('')
      setStaged((current) => [...current, suggestion])
    },
    onUnstage: (suggestion) =>
      setStaged((current) => current.filter((entry) => entry.key !== suggestion.key)),
    sharing,
    onShare: share,
    onCancelStaged: () => {
      setStaged([])
      setQuery('')
    },
    onRemove: (person) =>
      void removal.confirmAndRemove({ shareId: person.key, name: teamSharePersonName(person) }),
    removal,
    onResend: (person) =>
      void resendBotTeamShare(bot, person.key)
        .then(({ emailed }) => {
          if (!emailed) {
            toast.message(t('bots.teamShare.emailNotSent', 'Email not sent yet'))
          }
        })
        .catch(failed),
    onShareAgain: (person) => void resendBotTeamShare(bot, person.key).catch(failed)
  }
}
