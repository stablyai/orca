// Who can ask › Add people: the desktop's BotWhoCanAskPicker as a page. Tick people found in one
// connector's workspace, then Add them together; whoever can already ask is left out.
import { useEffect, useState } from 'react'
import { BOT_MAX_MEMBERS, type BotMember } from '../../../../src/shared/bot-types'
import {
  foundAsMember,
  tellNamesakesApart,
  type BotPeopleFound,
  type BotPersonFound
} from '../../../../src/shared/bots/access/bot-people-found'
import { memberSearchText } from '../../../../src/shared/bots/access/bot-member-search-text'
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

const NoMatch = ({ title, detail }: { title: string; detail?: string }) => (
  <MobileStateView title={title} message={detail} />
)

export function MobileBotWhoCanAskPicker(props: {
  connector: WhoCanAskConnector
  /** Everyone who can ask the agent, on every connector. */
  members: readonly BotMember[]
  /** Kept from a Give access the owner backed out of. */
  initialPicked: BotMember[]
  onCancel: () => void
  onPicked: (picked: BotMember[]) => void
}) {
  const t = useMobileTranslation()
  const { connector } = props
  const [query, setQuery] = useState('')
  const [ticked, setTicked] = useState<BotMember[]>(props.initialPicked)
  const needle = memberSearchText(query).toLowerCase()
  const idle = needle === '' ? connector.idleHint : undefined
  const { search, seen, retry } = useMemberSearch(connector, query, idle !== undefined)
  const listed = connector.listed
  const added = new Set(listed.map((member) => member.id))
  // Against everyone seen so far, so a name told apart once stays so until it is saved.
  const everyone = [...seen.values(), ...listed, ...ticked]
  const picked = tellNamesakesApart(ticked, everyone)
  const count = added.size + picked.length
  const cap = Math.min(connector.max, BOT_MAX_MEMBERS - props.members.length + added.size)
  const full = count >= cap
  const isPicked = (id: string): boolean => picked.some((entry) => entry.id === id)
  const toggle = (member: BotMember): void =>
    setTicked((current) =>
      isPicked(member.id) ? current.filter((entry) => entry.id !== member.id) : [...current, member]
    )

  const found =
    search.status === 'ready' && !idle ? tellNamesakesApart(search.found.members, everyone) : []
  const isOwner = (id: string): boolean => connector.ownerIds.includes(id)
  const addable = found.filter((person) => !added.has(person.id) && !isOwner(person.id))
  // Somebody who can ask already shows only when a search finds them, greyed.
  const withAccess = needle === '' ? [] : found.filter((person) => !addable.includes(person))
  const roles = addable.filter((entry) => entry.role)
  const groups = addable.filter((entry) => entry.group)
  const individuals = addable.filter((entry) => !entry.role && !entry.group)
  const handleLine = (name: string, handle: string | undefined) =>
    handle && handle !== name ? handle : undefined

  const pickRow = (member: BotMember, handle?: string) => {
    const on = isPicked(member.id)
    return (
      <ListRow
        key={member.id}
        leading={<MobileWhoCanAskMemberFace member={member} />}
        title={whoCanAskName(member)}
        wrapTitle={member.source === 'lark'}
        subtitle={handleLine(member.name, handle)}
        selected={on}
        accessibilityRole="checkbox"
        disabled={full && !on}
        onPress={() => toggle(member)}
      />
    )
  }
  const pickGroup = (heading: string, rows: readonly BotPersonFound[]) =>
    rows.length > 0 ? (
      <>
        <SectionHeader title={heading} />
        <ListGroup separatorInset={WHO_FACE_INSET}>
          {rows.map((entry) =>
            pickRow(foundAsMember(entry, connector.stamp), handleLine(entry.name, entry.handle))
          )}
        </ListGroup>
      </>
    ) : null
  // Ticked people the current search no longer shows stay on top, so what's added is on screen.
  const offScreen = picked.filter((member) => !addable.some((person) => person.id === member.id))

  const findsColleagues = search.status === 'ready' && search.found.findsColleagues === true
  const partFailed = search.status === 'ready' && search.found.searchFailed === true
  const searchError =
    search.status === 'failed' ? search.error : partFailed ? connector.errorMessage('') : null
  const failedView = searchError ? (
    <MobileStateView
      title={searchError}
      action={{ label: t('bots.whoCanAsk.retry', 'Try again'), onPress: retry }}
    />
  ) : null
  const cutShort = search.status === 'ready' && !idle && !partFailed && !search.found.complete
  const people = idle ? (
    <MobileStateView title={idle.title} message={idle.detail} />
  ) : search.status === 'loading' ? (
    <MobileStateView loading title={t('bots.whoCanAsk.searching', 'Searching…')} />
  ) : addable.length > 0 ? (
    <>
      {connector.rolesHeading ? pickGroup(connector.rolesHeading, roles) : null}
      {connector.groupsHeading ? pickGroup(connector.groupsHeading, groups) : null}
      {pickGroup(connector.peopleHeading, individuals)}
      {failedView}
    </>
  ) : failedView ? (
    failedView
  ) : needle === '' && connector.emptyHint && !findsColleagues ? (
    <NoMatch {...connector.emptyHint} />
  ) : withAccess.length > 0 || (needle === '' && cutShort) ? null : found.length > 0 ? (
    <MobileStateView title={t('bots.whoCanAsk.nobodyLeft', 'No one to add')} />
  ) : needle === '' ? null : (
    <NoMatch
      {...connector.noMatch(query.trim())}
      // Its advice is for an app that knows only who it met.
      {...(findsColleagues ? { detail: undefined } : {})}
    />
  )
  // One line under the list: why rows stopped taking ticks, or that the list is cut short.
  const note =
    count >= cap * 0.9
      ? t(
          'bots.whoCanAsk.nearlyFull',
          '{{count}} of {{max}} added. At {{max}}, remove someone to add another.',
          { count, max: cap }
        )
      : cutShort
        ? t('bots.whoCanAsk.incomplete', 'Not everyone is listed. Search by name to find someone.')
        : null

  return (
    <>
      <SheetHeader
        title={t('bots.whoCanAsk.addPeople', 'Add people')}
        subtitle={connector.title}
        leading={{ label: t('bots.whoCanAsk.cancel', 'Cancel'), onPress: props.onCancel }}
        trailing={{
          label: t('bots.whoCanAsk.add', 'Add'),
          disabled: picked.length === 0,
          onPress: () => props.onPicked(picked)
        }}
      />
      <MobileSearchField
        value={query}
        onChangeText={setQuery}
        placeholder={connector.searchPlaceholder}
        autoFocus
      />
      {offScreen.length > 0 ? (
        <>
          <SectionHeader title={t('bots.whoCanAsk.selectedHeading', 'Selected')} />
          <ListGroup separatorInset={WHO_FACE_INSET}>
            {offScreen.map((member) => pickRow(member))}
          </ListGroup>
        </>
      ) : null}
      {people}
      {withAccess.length > 0 ? (
        <ListGroup separatorInset={WHO_FACE_INSET} style={{ marginTop: 16 }}>
          {withAccess.map((person) => {
            const member = foundAsMember(person, connector.stamp)
            return (
              <ListRow
                key={member.id}
                leading={<MobileWhoCanAskMemberFace member={member} />}
                title={whoCanAskName(member)}
                wrapTitle={member.source === 'lark'}
                value={t('bots.whoCanAsk.canAsk', 'Can ask')}
                disabled
              />
            )
          })}
        </ListGroup>
      ) : null}
      {note ? <SettingsNote>{note}</SettingsNote> : null}
    </>
  )
}
