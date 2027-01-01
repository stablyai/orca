// The one owner of an agent's people list, for the Share dialog and Settings › Sharing alike: picks
// wait as chips until Share adds them through its host, which emails each invite as its signed-in
// account (the owner row); removes and re-sends too. Only Orca people: Slack and GitHub people are
// each connector's Who can ask. Every share asks Give access first, here, whoever draws the list.
import { useRef, useState } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import type { Bot } from '../../../../../shared/bot-types'
import { botAccountDisplayName } from '../../../../../shared/bots/chats/bot-home-of'
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import { botShareJoined } from '#shared/bots/sharing/bot-team-shares'
import { botErrorMessage } from '../core/bot-presentation'
import {
  teamSharePeople,
  teamShareSuggestions,
  teamSharePersonName,
  teamSharePersonWaiting,
  type TeamShareOwner,
  type TeamSharePerson,
  type TeamShareSuggestion
} from './bot-team-share-people'
import { addBotTeamShare, resendBotTeamShare } from './bot-team-share-rpc'
import { stagedName } from './BotTeamShareStagedChip'
import { GiveAccessFacts, GiveAccessTile, giveAccessWords } from './give-access-confirm'
import { useBotTeamEveryone, type BotTeamEveryoneRow } from './use-bot-team-everyone'
import { useRemoveTeammateAccess, type TeammateAccessRemoval } from './use-remove-teammate-access'

export type BotTeamShareList = {
  /** The account the agent's host is signed in as; null while it isn't, and with `beyondTeam`. */
  owner: TeamShareOwner | null
  /** "Everyone on the team"; none without a team, or while the host hasn't answered. */
  everyone: BotTeamEveryoneRow | null
  /** Added by hand; who has the agent from the team alone is behind `everyone`. */
  people: readonly TeamSharePerson[]
  query: string
  onQueryChange: (query: string) => void
  /** What the field found for `query`; null while it is empty. */
  suggestions: readonly TeamShareSuggestion[] | null
  /** Picked in the field, not saved until Share. */
  staged: readonly TeamShareSuggestion[]
  onStage: (suggestion: TeamShareSuggestion) => void
  onUnstage: (suggestion: TeamShareSuggestion) => void
  /** Asks Give access, then saves the picks; true once added, false (picks kept) if declined or failed. */
  onShare: () => Promise<boolean>
  /** Give access in place (`asksInPlace`), for whom; it stays up until the grant settles. */
  giveAsk: readonly string[] | null
  answerGive: (give: boolean) => void
  /** Share is saving; its buttons wait until it settles. */
  sharing: boolean
  onCancelStaged: () => void
  /** Asks in the app's confirm unless skipped, then removes. */
  onRemove: (person: TeamSharePerson) => void
  removal: TeammateAccessRemoval
  onResend: (person: TeamSharePerson) => void
  /** A declined person, asked again under a new share id. */
  onShareAgain: (person: Extract<TeamSharePerson, { kind: 'account' }>) => Promise<boolean>
  /** The team gives the agent now, so `people` are only those added by hand, without the owner. */
  beyondTeam: boolean
}

export function useBotTeamShareList(
  bot: Bot,
  {
    asksInPlace = false,
    readsTeam = true
  }: {
    /** The caller draws Give access itself from `giveAsk`; else it opens in the app's confirm. */
    asksInPlace?: boolean
    /** Off for a list without the team's switch. */
    readsTeam?: boolean
  } = {}
): BotTeamShareList {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [giveAsk, setGiveAsk] = useState<readonly string[] | null>(null)
  const answerRef = useRef<((give: boolean) => void) | null>(null)
  const [query, setQuery] = useState('')
  const [staged, setStaged] = useState<TeamShareSuggestion[]>([])
  const [sharing, setSharing] = useState(false)
  const account = useBotHostOrcaAccount(bot.hostId)
  const everyone = useBotTeamEveryone(bot, readsTeam)
  const removal = useRemoveTeammateAccess(bot, everyone?.roles)
  const askingTeam = useRef(false)
  // Once somebody from the team is in, turning it off ends their work, so it asks.
  const confirmTeamOff = async (): Promise<void> => {
    if (askingTeam.current) {
      return
    }
    askingTeam.current = true
    const team = everyone?.teamName.trim()
    const confirmed = await confirm({
      title: team
        ? t('bots.teamShare.everyone.offTitle', 'Turn off access for everyone at {{team}}?', {
            team
          })
        : t(
            'bots.teamShare.everyone.offTitleUnnamed',
            'Turn off access for everyone on your team?'
          ),
      description: t(
        'bots.teamShare.everyone.offBody',
        'They lose access to {{agent}}. Their workspaces on your computer close, and automations made for them are paused. Their chats stay. People you added by hand keep their access.',
        { agent: bot.name }
      ),
      confirmLabel: t('bots.teamShare.everyone.offConfirm', 'Turn off'),
      confirmVariant: 'destructive'
    })
    askingTeam.current = false
    if (confirmed) {
      everyone?.onSwitch(false)
    }
  }
  const switchTeam = (on: boolean): void => {
    if (
      !on &&
      bot.shares?.some(
        (share) => share.kind === 'account' && isTeamShareId(share.shareId) && botShareJoined(share)
      )
    ) {
      void confirmTeamOff()
    } else {
      everyone?.onSwitch(on)
    }
  }
  const owner =
    account?.state === 'signed-in' && account.email
      ? { name: botAccountDisplayName(account) ?? account.email, email: account.email }
      : null
  const failed = (error: unknown) => toast.error(botErrorMessage(error))
  const stagedKeys = new Set(staged.map((suggestion) => suggestion.key))
  const suggestions =
    teamShareSuggestions(query, bot.shares)?.filter(
      (suggestion) => !stagedKeys.has(suggestion.key)
    ) ?? null
  const askGive = (names: readonly string[]): Promise<boolean> => {
    if (asksInPlace) {
      return new Promise((resolve) => {
        answerRef.current = resolve
        setGiveAsk(names)
      })
    }
    return confirm({
      surface: 'security',
      ...giveAccessWords(t, bot.name, names),
      media: <GiveAccessTile />,
      details: <GiveAccessFacts t={t} agent={bot.name} />,
      confirmVariant: 'destructive'
    })
  }
  // Every grant, a first share or Share again, asks Give access, then saves. In place, the ask stays
  // up (busy) until the save settles, so the dialog closes straight from it.
  const grant = async (
    names: readonly string[],
    save: () => Promise<unknown>
  ): Promise<boolean> => {
    if (!(await askGive(names))) {
      return false
    }
    setSharing(true)
    const saved = await save().then(
      () => true,
      (error: unknown) => {
        failed(error)
        return false
      }
    )
    setSharing(false)
    setGiveAsk(null)
    return saved
  }
  const share = async (): Promise<boolean> => {
    // Only these leave the field once saved; a pick added meanwhile stays.
    const sent = staged
    if (sent.length === 0) {
      return false
    }
    const saved = await grant(sent.map(stagedName), () =>
      addBotTeamShare(
        bot,
        sent.map((suggestion) => suggestion.email)
      )
    )
    if (saved) {
      setStaged((current) => current.filter((entry) => !sent.includes(entry)))
    }
    return saved
  }
  // Paused or not readable, the team gives nobody the agent: everybody who has it is listed then.
  const beyondTeam =
    readsTeam && everyone !== null && everyone.on && everyone.readable && !everyone.paused
  const people = teamSharePeople(bot.shares).filter((person) => {
    if (person.kind !== 'account' || !isTeamShareId(person.key)) {
      return true
    }
    // Who declined is listed only to be asked again, once the host says they can be; who was asked
    // again and has not answered, only in People.
    return person.answer === 'declined'
      ? !beyondTeam && everyone?.askAgain.includes(person.key)
      : person.answer === 'pending'
        ? !readsTeam
        : !everyone
  })
  return {
    owner: beyondTeam ? null : owner,
    everyone: everyone && { ...everyone, onSwitch: switchTeam },
    people,
    beyondTeam,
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
    giveAsk,
    answerGive: (give) => {
      if (give) {
        setSharing(true)
      } else {
        setGiveAsk(null)
      }
      answerRef.current?.(give)
      answerRef.current = null
    },
    onCancelStaged: () => {
      setStaged([])
      setQuery('')
    },
    // Someone who never got in loses nothing, so only access that was taken up asks first.
    onRemove: (person) => {
      const removable = { shareId: person.key, name: teamSharePersonName(person) }
      void (teamSharePersonWaiting(person)
        ? removal.remove(removable)
        : removal.confirmAndRemove(removable))
    },
    removal,
    onResend: (person) =>
      void resendBotTeamShare(bot, person.key, true)
        .then(({ emailed }) => {
          if (!emailed) {
            toast.message(t('bots.teamShare.emailNotSent', 'Email not sent'))
          }
        })
        .catch(failed),
    // A declined person is asked again under a new share id: a new grant once they accept.
    onShareAgain: (person) =>
      grant([teamSharePersonName(person)], () => resendBotTeamShare(bot, person.key, false))
  }
}
