// Who can ask › Add people: the desktop's BotWhoCanAskPicker as a page. Who can ask already comes first,
// ticked; ticking adds and unticking takes out, once saved.
import { useEffect, useState } from 'react'
import type { BotMember } from '#shared/bot-types'
import {
  foundAsMember,
  tellNamesakesApart,
  type BotPeopleFound,
  type BotPersonFound
} from '#shared/bots/access/bot-people-found'
import {
  memberTickChanges,
  memberTickRoom,
  memberTickRows,
  openMemberTicks,
  type BotMemberChanges,
  type BotMemberTicks
} from '#shared/bots/access/bot-member-ticks'
import { memberSearchText } from '#shared/bots/access/bot-member-search-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { MobileSearchField } from '../../components/controls/MobileSearchField'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { MobileWhoCanAskMemberFace, WHO_FACE_INSET, whoCanAskName } from './MobileWhoCanAskRows'
import type { WhoCanAskConnector } from '../connectors/who-can-ask-connectors'

const SEARCH_DEBOUNCE_MS = 250

type Search =
  | { status: 'loading' }
  | { status: 'ready'; found: BotPeopleFound }
  | { status: 'failed'; error: string }

function useMemberSearch(
  connector: WhoCanAskConnector,
  query: string,
  idle: boolean
): { search: Search; seen: ReadonlyMap<string, BotPersonFound>; retry: () => void } {
  const [search, setSearch] = useState<Search>({ status: 'loading' })
  const [seen, setSeen] = useState<ReadonlyMap<string, BotPersonFound>>(new Map())
  const [attempt, setAttempt] = useState(0)
  const { search: find, errorMessage } = connector
  useEffect(() => {
    if (!find || idle) {
      return
    }
    let current = true
    setSearch({ status: 'loading' })
    const timer = setTimeout(() => {
      void find(memberSearchText(query)).then((result) => {
        if (current) {
          if (result.ok) {
            const { members } = result.value
            setSeen((known) => new Map([...known, ...members.map((one) => [one.id, one] as const)]))
          }
          setSearch(
            result.ok
              ? { status: 'ready', found: result.value }
              : { status: 'failed', error: errorMessage(result.error) }
          )
        }
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
    // Keyed by connector, not its search: a route read rebuilds that without changing what it finds.
  }, [connector.key, query, attempt, idle])
  return { search, seen, retry: () => setAttempt((count) => count + 1) }
}

const matchesName = (name: string, searchWords: readonly ComposedSearchQuery[]): boolean => {
  const text = foldSearchText(name)
  return searchWords.every((word) => includesComposedSearchText(text, word))
}

const NoMatch = ({ title, detail }: { title: string; detail?: string }) => (
  <MobileStateView title={title} message={detail} />
)

export function MobileBotWhoCanAskPicker(props: {
  connector: WhoCanAskConnector
  /** Everyone who can ask the agent, on every connector. */
  members: readonly BotMember[]
  /** Kept from a Give access the owner backed out of. */
  initialTicks: BotMemberTicks
  onCancel: () => void
  onSave: (changes: BotMemberChanges, ticks: BotMemberTicks) => void
}) {
  const t = useMobileTranslation()
  const { connector } = props
  const [query, setQuery] = useState('')
  const [pressed, setPressed] = useState<BotMemberTicks>(props.initialTicks)
  const searchWords = toSearchWords(memberSearchText(query))
  const idle = searchWords.length === 0 ? connector.idleHint : undefined
  const { search, seen, retry } = useMemberSearch(connector, query, idle !== undefined)
  const { listed } = connector
  const [opened] = useState(listed)
  const ticks = openMemberTicks(pressed, listed)
  useEffect(() => {
    if (ticks !== pressed) {
      setPressed(ticks)
    }
  }, [ticks, pressed])
  const changes = memberTickChanges(listed, ticks)
  // Against everyone seen so far, so a name told apart once stays so until it is saved.
  const everyone = [...seen.values(), ...listed, ...changes.added]
  const { cap, full } = memberTickRoom(props.members.length, listed.length, connector.max, changes)

  const found =
    search.status === 'ready' && !idle ? tellNamesakesApart(search.found.members, everyone) : []
  const handles = new Map(found.map((person) => [person.id, person.handle]))
  const rows = memberTickRows({
    opened,
    listed,
    ticks,
    found,
    isOwner: (id) => connector.ownerIds.includes(id),
    matches: (member) => matchesName(whoCanAskName(member), searchWords)
  })
  const shown = [
    ...rows.first,
    ...rows.found.map((person) => foundAsMember(person, connector.stamp))
  ]
  const roles = connector.rolesHeading ? shown.filter((entry) => entry.kind === 'role') : []
  const groups = connector.groupsHeading ? shown.filter((entry) => entry.kind === 'group') : []
  const individuals = shown.filter((entry) => !roles.includes(entry) && !groups.includes(entry))

  const pickRow = (member: BotMember) => {
    const on = ticks.get(member.id)?.on ?? listed.some((entry) => entry.id === member.id)
    const handle = handles.get(member.id)
    return (
      <ListRow
        key={member.id}
        leading={<MobileWhoCanAskMemberFace member={member} />}
        title={whoCanAskName(member)}
        wrapTitle={member.source === 'lark'}
        subtitle={handle !== member.name ? handle : undefined}
        selected={on}
        accessibilityRole="checkbox"
        disabled={full && !on}
        onPress={() => setPressed((now) => new Map(now).set(member.id, { member, on: !on }))}
      />
    )
  }
  const pickGroup = (members: readonly BotMember[], heading = connector.peopleHeading) =>
    members.length > 0 ? (
      <>
        <SectionHeader title={heading} />
        <ListGroup separatorInset={WHO_FACE_INSET}>{members.map(pickRow)}</ListGroup>
      </>
    ) : null

  const findsColleagues = search.status === 'ready' && search.found.findsColleagues === true
  const partFailed = search.status === 'ready' && search.found.searchFailed === true
  const searchError =
    search.status === 'failed' ? search.error : partFailed ? connector.errorMessage('') : null
  const people = idle ? (
    <MobileStateView title={idle.title} message={idle.detail} />
  ) : search.status === 'loading' ? (
    <MobileStateView loading title={t('bots.whoCanAsk.searching', 'Searching…')} />
  ) : searchError ? (
    <MobileStateView
      title={searchError}
      action={{ label: t('bots.whoCanAsk.retry', 'Try again'), onPress: retry }}
    />
  ) : searchWords.length === 0 &&
    rows.found.length === 0 &&
    connector.emptyHint &&
    !findsColleagues ? (
    <NoMatch {...connector.emptyHint} />
  ) : shown.length === 0 && found.length > 0 ? (
    // Only the owner was found, who isn't in the list.
    <MobileStateView title={t('bots.whoCanAsk.allAdded', 'They can already ask')} />
  ) : searchWords.length === 0 ||
    // One that finds only exact usernames says so, whoever else a part of a name fits.
    (shown.length > 0 && (found.length > 0 || !connector.idleHint)) ? null : (
    <NoMatch
      {...connector.noMatch(query.trim())}
      // Its advice is for an app that knows only who it met.
      {...(findsColleagues ? { detail: undefined } : {})}
    />
  )
  // One line under the list: why rows stopped taking ticks, or that the list is cut short.
  const note = full
    ? t('bots.whoCanAsk.cap', '{{count}} people is the most here.', { count: cap })
    : search.status === 'ready' && !idle && !partFailed && !search.found.complete
      ? t('bots.whoCanAsk.incomplete', 'Not everyone is listed. Search by name to find someone.')
      : null
  const differs = changes.added.length + changes.removed.length > 0

  return (
    <>
      <SheetHeader
        title={t('bots.whoCanAsk.addPeople', 'Add people')}
        subtitle={connector.title}
        leading={{ label: t('bots.whoCanAsk.cancel', 'Cancel'), onPress: props.onCancel }}
        trailing={
          differs
            ? {
                label: t('common.save', 'Save'),
                onPress: () =>
                  props.onSave(
                    { ...changes, added: tellNamesakesApart(changes.added, everyone) },
                    ticks
                  )
              }
            : undefined
        }
      />
      <MobileSearchField
        value={query}
        onChangeText={setQuery}
        placeholder={connector.searchPlaceholder}
        autoFocus
      />
      {pickGroup(roles, connector.rolesHeading)}
      {pickGroup(groups, connector.groupsHeading)}
      {pickGroup(individuals)}
      {people}
      {note ? <SettingsNote>{note}</SettingsNote> : null}
    </>
  )
}
