// The one owner of an agent's people list, for the Share dialog and Settings › Sharing alike: picks
// wait as chips until Share adds them through its host, which emails each invite as its signed-in
// account (the owner row); removes and re-sends too. Only Orca people: Slack and GitHub people are
// each connector's Who can ask. Every share asks Give access first, here, whoever draws the list.
import { useMemo, useRef, useState } from 'react'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOrcaAccount } from '@/lib/bot-host-orca-account'
import type { Bot } from '../../../../../shared/bot-types'
import { botAccountDisplayName } from '../../../../../shared/bots/chats/bot-home-of'
import type { BotShareLevel } from '#shared/bots/sharing/bot-share-role'
import { botShareJoined } from '#shared/bots/sharing/bot-team-shares'
import { botErrorMessage, botFailureOf } from '../core/bot-presentation'
import {
  listedOwnLevel,
  teamSharePeople,
  teamSharePersonWaiting,
  type TeamSharePerson
} from '#shared/bots/sharing/bot-share-people'
import {
  teamShareSuggestions,
  teamSharePersonLabel,
  teamSharePersonName,
  type TeamShareOwner,
  type TeamShareSuggestion
} from './bot-team-share-people'
import { addBotTeamShare, resendBotTeamShare, setBotTeamShareLevel } from './bot-team-share-rpc'
import { useBotShareLevels } from './BotTeamShareLevels'
import { stagedName } from './BotTeamShareStagedChip'
import {
  GiveAccessFacts,
  GiveAccessTile,
  giveAccessWords,
  type GiveAccessAsk
} from './give-access-confirm'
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
  /** Why the picks weren't added, until they change. */
  refusal?: string
  /** Asks Give access, then saves the picks; true once added, false (picks kept) if declined or failed. */
  onShare: () => Promise<boolean>
  /** Give access in place (`asksInPlace`); it stays up until the grant settles. */
  giveAsk: GiveAccessAsk | null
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
  /** Makes somebody a Member, or an Admin once asked; absent while the host knows no levels. */
  onSetLevel?: (person: TeamSharePerson, level: BotShareLevel) => Promise<boolean>
  /** The agent's computer knows levels, so each row says its own. */
  showsLevels: boolean
  /** On an Admin's list: the owner, whose computer and accounts the agent uses. */
  ownersName?: string
  /** Whose level is being saved, by share id: it can't be changed until that is through. */
  savingLevels: ReadonlySet<string>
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
  const [giveAsk, setGiveAsk] = useState<GiveAccessAsk | null>(null)
  const answerRef = useRef<((give: boolean) => void) | null>(null)
  const [query, setQuery] = useState('')
  const [staged, setStaged] = useState<TeamShareSuggestion[]>([])
  // Grants being saved: on Settings › Sharing a second one can start before the first is through.
  const [granting, setGranting] = useState(0)
  const sharing = granting > 0
  const [refusal, setRefusal] = useState<string>()
  const [savingLevels, setSavingLevels] = useState<ReadonlySet<string>>(new Set())
  const account = useBotHostOrcaAccount(bot.hostId, !bot.shareViewer)
  const everyone = useBotTeamEveryone(bot, readsTeam)
  const levels = useBotShareLevels(bot)
  // An Admin's or a Member's list: its host sends it one, and the computer and accounts are the owner's.
  const viewer = bot.shareViewer
  const shares = viewer ? (levels ? viewer.people : undefined) : bot.shares
  const ownersName = viewer
    ? (viewer.ownerName ?? t('bots.teamShare.theOwner', 'the owner'))
    : undefined
  const roles = everyone?.roles
  const teamHasToo = useMemo(
    () => (viewer ? viewer.teamHasToo : roles && Object.keys(roles)),
    [viewer, roles]
  )
  const removal = useRemoveTeammateAccess(bot, teamHasToo, ownersName)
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
        (share) => share.kind === 'account' && !listedOwnLevel(share) && botShareJoined(share)
      )
    ) {
      void confirmTeamOff()
    } else {
      everyone?.onSwitch(on)
    }
  }
  const owner: TeamShareOwner | null = viewer
    ? {
        name: viewer.ownerName ?? t('bots.teamShare.owner', 'Owner'),
        email: '',
        notYou: true
      }
    : account?.state === 'signed-in' && account.email
      ? { name: botAccountDisplayName(account) ?? account.email, email: account.email }
      : null
  const failed = (error: unknown) => toast.error(botErrorMessage(error))
  // Under the field with the picks; anything else done to a row says why in a message.
  const refused = (error: unknown) =>
    botFailureOf(error)?.code === 'shareOutsideTeam'
      ? setRefusal(botErrorMessage(error))
      : failed(error)
  const stagedKeys = new Set(staged.map((suggestion) => suggestion.key))
  const suggestions =
    teamShareSuggestions(query, shares, viewer !== undefined)?.filter(
      (suggestion) => !stagedKeys.has(suggestion.key)
    ) ?? null
  const askGive = (ask: GiveAccessAsk): Promise<boolean> => {
    if (asksInPlace) {
      return new Promise((resolve) => {
        answerRef.current = resolve
        setGiveAsk(ask)
      })
    }
    return confirm({
      surface: 'security',
      ...giveAccessWords(t, bot.name, ask),
      media: <GiveAccessTile />,
      details: <GiveAccessFacts t={t} agent={bot.name} level={ask.level} owner={ask.owner} />,
      confirmVariant: 'destructive'
    })
  }
  // Every grant, a first share or Share again, asks Give access, then saves. In place, the ask stays
  // up (busy) until the save settles, so the dialog closes straight from it.
  const grant = async (
    ask: GiveAccessAsk,
    save: () => Promise<unknown>,
    onError: (error: unknown) => unknown = failed
  ): Promise<boolean> => {
    if (!(await askGive(ownersName ? { ...ask, owner: ownersName } : ask))) {
      return false
    }
    setGranting((count) => count + 1)
    const saved = await save().then(
      () => true,
      (error: unknown) => {
        onError(error)
        return false
      }
    )
    setGranting((count) => count - 1)
    setGiveAsk(null)
    return saved
  }
  const share = async (): Promise<boolean> => {
    // Only these leave the field once saved; a pick added meanwhile stays.
    const sent = staged
    if (sent.length === 0) {
      return false
    }
    const saved = await grant(
      { names: sent.map(stagedName), ...(levels ? { level: 'member' } : {}) },
      () =>
        addBotTeamShare(
          bot,
          sent.map((suggestion) => suggestion.email)
        ),
      refused
    )
    if (saved) {
      setStaged((current) => current.filter((entry) => !sent.includes(entry)))
    }
    return saved
  }
  const setLevel = (person: TeamSharePerson, level: BotShareLevel): Promise<boolean> => {
    const save = () => {
      setSavingLevels((current) => new Set(current).add(person.key))
      return setBotTeamShareLevel(bot, person.key, level).finally(() =>
        setSavingLevels((current) => new Set([...current].filter((key) => key !== person.key)))
      )
    }
    return level === 'admin'
      ? grant({ names: [teamSharePersonLabel(person, people)], level, makesAdmin: true }, save)
      : save().then(
          () => true,
          (error: unknown) => {
            failed(error)
            return false
          }
        )
  }
  // Paused or not readable, the team gives nobody the agent: everybody who has it is listed then.
  const beyondTeam =
    !levels &&
    readsTeam &&
    everyone !== null &&
    everyone.on &&
    everyone.readable &&
    !everyone.paused
  const ownId = shares?.find(
    (share) => share.kind === 'account' && share.accountId === viewer?.accountId
  )?.shareId
  const listed = teamSharePeople(shares).map((person): TeamSharePerson => ({
    ...person,
    ...(viewer && (viewer.role === 'member' || person.level === 'admin' || person.fromTeam)
      ? { fixed: true }
      : {}),
    ...(person.key === ownId ? { you: true } : {})
  }))
  const people = listed.filter((person) => {
    // An Admin sees everybody who can't be added again.
    if (viewer || person.kind !== 'account' || !person.fromTeam) {
      return true
    }
    // Who declined is listed only to be asked again, once the host says they can be; who was asked
    // again and has not answered, only in People.
    return person.answer === 'declined'
      ? !beyondTeam && everyone?.askAgain.includes(person.key)
      : person.answer === 'pending'
        ? !readsTeam
        : levels || !everyone
  })
  return {
    owner: beyondTeam ? null : owner,
    everyone: everyone && { ...everyone, onSwitch: switchTeam },
    people,
    beyondTeam,
    query,
    onQueryChange: (next) => {
      setRefusal(undefined)
      setQuery(next)
    },
    suggestions,
    staged,
    onStage: (suggestion) => {
      setQuery('')
      setRefusal(undefined)
      setStaged((current) => [...current, suggestion])
    },
    onUnstage: (suggestion) => {
      setRefusal(undefined)
      setStaged((current) => current.filter((entry) => entry.key !== suggestion.key))
    },
    ...(refusal ? { refusal } : {}),
    sharing,
    onShare: share,
    giveAsk,
    answerGive: (give) => {
      if (!give) {
        setGiveAsk(null)
      }
      answerRef.current?.(give)
      answerRef.current = null
    },
    onCancelStaged: () => {
      setRefusal(undefined)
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
      grant(
        levels
          ? { names: [teamSharePersonLabel(person, people)], level: person.level }
          : { names: [teamSharePersonName(person)] },
        () => resendBotTeamShare(bot, person.key, false)
      ),
    savingLevels,
    showsLevels: levels,
    ...(ownersName ? { ownersName } : {}),
    ...(levels && !viewer ? { onSetLevel: setLevel } : {})
  }
}
