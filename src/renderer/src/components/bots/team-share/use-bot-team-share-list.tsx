// The one owner of an agent's people list, for the Share dialog and Settings › Sharing alike: picks
// wait as chips until Share adds them through its host, which emails each invite as its signed-in
// account (the owner row); removes and re-sends too. Only Orca people: Slack and GitHub people are
// each connector's Who can ask. Every full-access share asks Give access first, here, whoever draws the
// list; a view-only one gives nothing that asks about.
import { useRef, useState } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import { useBotHostHas } from '@/lib/bot-host-status'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BOTS_SHARE_VIEW_ONLY_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotSharePagePart, BotSharePageShows } from '#shared/bots/sharing/bot-share-page'
import type { Bot } from '../../../../../shared/bot-types'
import { botAccountDisplayName } from '../../../../../shared/bots/chats/bot-home-of'
import { isTeamShareId } from '#shared/bots/sharing/bot-share-role'
import { botErrorMessage } from '../core/bot-presentation'
import {
  teamShareOtherAccess,
  teamSharePeople,
  teamShareSuggestions,
  teamSharePersonName,
  teamSharePersonWaiting,
  type TeamShareAccess,
  type TeamShareOtherAccess,
  type TeamShareOwner,
  type TeamSharePerson,
  type TeamShareSuggestion
} from './bot-team-share-people'
import {
  addBotTeamShare,
  addBotViewOnlyShare,
  resendBotTeamShare,
  setBotSharePagePart
} from './bot-team-share-rpc'
import { stagedName } from './BotTeamShareStagedChip'
import { GiveAccessFacts, GiveAccessTile, giveAccessWords } from './give-access-confirm'
import { useBotTeamEveryone, type BotTeamEveryoneRow } from './use-bot-team-everyone'
import {
  removableTeammate,
  useRemoveTeammateAccess,
  type TeammateAccessRemoval
} from './use-remove-teammate-access'

export type BotTeamShareList = {
  /** The account the agent's host is signed in as; null while it isn't, and with `beyondTeam`. */
  owner: TeamShareOwner | null
  /** "Everyone on the team"; none without a team, or while the host hasn't answered. */
  everyone: BotTeamEveryoneRow | null
  /** Added by hand, with full access or as View only; who has the agent from the team alone is behind
   *  `everyone`. */
  people: readonly TeamSharePerson[]
  query: string
  onQueryChange: (query: string) => void
  /** What the field found for `query`; null while it is empty. */
  suggestions: readonly TeamShareSuggestion[] | null
  /** Picked in the field, not saved until Share. */
  staged: readonly TeamShareSuggestion[]
  onStage: (suggestion: TeamShareSuggestion) => void
  onUnstage: (suggestion: TeamShareSuggestion) => void
  /** What Share gives the picks; full access until the owner picks View only. */
  access: TeamShareAccess
  /** Null where View only isn't offered: the agent's computer is too old for it, or shares no agents. */
  onAccessChange: ((access: TeamShareAccess) => void) | null
  /** The access the typed person already has instead of the picked one. */
  otherAccess: TeamShareOtherAccess | null
  /** What the owner added to the view-only page; null while nobody would open one. */
  page: ViewOnlyPageChoices | null
  /** Asks Give access for full access, then saves the picks; true once all are added, false if declined
   *  or failed (picks kept), or if the host skipped someone (they alone are kept). */
  onShare: () => Promise<boolean>
  /** Give access in place (`asksInPlace`), for whom; it stays up until the grant settles. */
  giveAsk: readonly string[] | null
  answerGive: (give: boolean) => void
  /** Share is saving; its buttons wait until it settles. */
  sharing: boolean
  /** A View only share is saving with no ask over the form, so its picks hold still until it settles. */
  locked: boolean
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

export type ViewOnlyPageChoices = {
  shows: BotSharePageShows
  /** The part being saved. */
  saving: BotSharePagePart | null
  onShow: (part: BotSharePagePart, shown: boolean) => void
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
  const [locked, setLocked] = useState(false)
  const [access, setAccess] = useState<TeamShareAccess>('full')
  const [savingPart, setSavingPart] = useState<BotSharePagePart | null>(null)
  const hostTakesViewOnly = useBotHostHas(bot.hostId, BOTS_SHARE_VIEW_ONLY_CAPABILITY)
  const viewOnlyOffered = useTeamSharingOffered() && hostTakesViewOnly
  const account = useBotHostOrcaAccount(bot.hostId)
  const everyone = useBotTeamEveryone(bot, readsTeam)
  const removal = useRemoveTeammateAccess(bot, everyone?.roles)
  const owner =
    account?.state === 'signed-in' && account.email
      ? { name: botAccountDisplayName(account) ?? account.email, email: account.email }
      : null
  const failed = (error: unknown) => toast.error(botErrorMessage(error))
  const stagedKeys = new Set(staged.map((suggestion) => suggestion.key))
  const suggestions =
    teamShareSuggestions(query, bot, access)?.filter(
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
  // Every full-access grant, a first share or Share again, asks Give access, then saves. In place, the
  // ask stays up (busy) until the save settles, so the dialog closes straight from it.
  const grant = async (
    given: TeamShareAccess,
    names: readonly string[],
    save: () => Promise<unknown>
  ): Promise<boolean> => {
    if (given === 'full' && !(await askGive(names))) {
      return false
    }
    setSharing(true)
    setLocked(given === 'view')
    const saved = await save().then(
      () => true,
      (error: unknown) => {
        failed(error)
        return false
      }
    )
    setSharing(false)
    setLocked(false)
    setGiveAsk(null)
    return saved
  }
  // The host adds nobody who has the other access: such a pick goes back to the field, which says why. It
  // holds one, so a refused one already there stays, and the others wait as picks.
  const backToField = (refused: readonly TeamShareSuggestion[], given: TeamShareAccess): void => {
    const [first] = refused
    if (first && teamShareOtherAccess(query, bot, given) === null) {
      setQuery(first.email)
      setStaged((current) => current.filter((entry) => entry !== first))
    }
  }
  const share = async (): Promise<boolean> => {
    // Only these leave the field once saved; a pick added meanwhile stays.
    const sent = staged
    if (sent.length === 0) {
      return false
    }
    // What was picked, even if the computer stopped offering it since: an old one refuses View only,
    // and it is never sent as full access instead.
    const add = access === 'view' ? addBotViewOnlyShare : addBotTeamShare
    let skipped: TeamShareSuggestion[] = []
    const saved = await grant(access, sent.map(stagedName), async () => {
      const answer = await add(
        bot,
        sent.map((suggestion) => suggestion.email)
      )
      skipped = sent.filter(({ email }) => teamShareOtherAccess(email, answer.bot, access) !== null)
    })
    if (!saved) {
      return false
    }
    // Who got the other access meanwhile wasn't added.
    setStaged((current) =>
      current.filter((entry) => !sent.includes(entry) || skipped.includes(entry))
    )
    backToField(skipped, access)
    return skipped.length === 0
  }
  const pickAccess = (next: TeamShareAccess): void => {
    setAccess(next)
    const refused = staged.filter(({ email }) => teamShareOtherAccess(email, bot, next) !== null)
    backToField(refused, next)
  }
  const showPart = async (part: BotSharePagePart, shown: boolean): Promise<void> => {
    setSavingPart(part)
    await setBotSharePagePart(bot, part, shown).catch(failed)
    setSavingPart(null)
  }
  // Paused or not readable, the team gives nobody the agent: everybody who has it is listed then.
  const beyondTeam =
    readsTeam && everyone !== null && everyone.on && everyone.readable && !everyone.paused
  const people = teamSharePeople(bot).filter((person) => {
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
    everyone,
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
    access,
    onAccessChange: viewOnlyOffered || access === 'view' ? pickAccess : null,
    otherAccess: teamShareOtherAccess(query, bot, access),
    page:
      hostTakesViewOnly && (access === 'view' || people.some(({ viewOnly }) => viewOnly))
        ? {
            shows: bot.sharePage ?? {},
            saving: savingPart,
            onShow: (part, shown) => void showPart(part, shown)
          }
        : null,
    sharing,
    locked,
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
      const removable = removableTeammate(person)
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
    onShareAgain: async (person) =>
      !locked &&
      grant(person.viewOnly ? 'view' : 'full', [teamSharePersonName(person)], () =>
        resendBotTeamShare(bot, person.key, false)
      )
  }
}
