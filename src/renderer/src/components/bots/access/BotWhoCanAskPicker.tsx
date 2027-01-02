import React, { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot, BotMember } from '#shared/bot-types'
import {
  foundAsMember,
  tellNamesakesApart,
  type BotPersonFound,
  type BotPeopleFound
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
import { BotMemberAvatar } from '../connectors/bot-connector-people'
import { LarkFindColleaguesNote } from '../lark/LarkFindColleaguesNote'
import type { BotWhoCanAskService } from './BotWhoCanAskList'

const SEARCH_DEBOUNCE_MS = 250

type Search =
  | { status: 'loading' }
  | { status: 'ready'; found: BotPeopleFound }
  | { status: 'failed'; error: string }

/** One connector's people for `query`, debounced; the Share dialog's Add field searches with it too. */
function useMemberSearch(
  service: BotWhoCanAskService,
  query: string
): { search: Search; seen: ReadonlyMap<string, BotPersonFound>; retry: () => void } {
  const [search, setSearch] = useState<Search>({ status: 'loading' })
  const [seen, setSeen] = useState<ReadonlyMap<string, BotPersonFound>>(new Map())
  const [attempt, setAttempt] = useState(0)
  const { search: find, errorMessage } = service
  useEffect(() => {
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
  }, [find, errorMessage, query, attempt])
  return { search, seen, retry: () => setAttempt((count) => count + 1) }
}

const matches = (name: string, words: readonly ComposedSearchQuery[]): boolean => {
  if (words.length === 0) {
    return true
  }
  const folded = foldSearchText(name)
  return words.every((word) => includesComposedSearchText(folded, word))
}

function PersonLabel({
  name,
  handle,
  wrap = false
}: {
  name: string
  handle?: string
  /** A Feishu/Lark name shows whole: its end can be all that tells it from another. */
  wrap?: boolean
}): React.JSX.Element {
  return (
    <span className={cn('min-w-0 flex-1', wrap ? 'break-words' : 'truncate')}>
      {name}
      {handle && handle !== name ? (
        <span className="ml-1.5 text-xs text-muted-foreground">{handle}</span>
      ) : null}
    </span>
  )
}

function PickerNote({ title, detail }: { title?: string; detail?: string }): React.JSX.Element {
  return (
    <div role="status" className="px-6 py-6 text-center text-sm text-muted-foreground">
      {title ? <p className="text-foreground">{title}</p> : null}
      {detail ? <p className="mt-1 text-xs">{detail}</p> : null}
    </div>
  )
}

/** The whole search failed, or only part of it, with what else was found still listed. */
function searchErrorOf(search: Search, service: BotWhoCanAskService): string | null {
  if (search.status === 'failed') {
    return search.error
  }
  return search.status === 'ready' && search.found.searchFailed ? service.errorMessage('') : null
}

/** For a button inside the list, which else takes its Enter for the highlighted person. */
const keepEnter = (event: React.KeyboardEvent): void => {
  if (event.key === 'Enter') {
    event.stopPropagation()
  }
}

function SearchFailedRow(p: { error: string; onRetry: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="alert" className="flex items-center gap-2 p-3 text-sm">
      <span className="min-w-0 flex-1 text-destructive">{p.error}</span>
      <Button size="xs" variant="outline" onKeyDown={keepEnter} onClick={p.onRetry}>
        {t('bots.whoCanAsk.retry', 'Try again')}
      </Button>
    </div>
  )
}

/** Under the list: that it is cut short, or that the app may not search the company yet. */
function FoundNotes({
  found,
  findColleaguesUrl
}: {
  found: BotPeopleFound
  findColleaguesUrl?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {!found.complete && !found.searchFailed ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.whoCanAsk.incomplete',
            'Not everyone is listed. Search by name to find someone.'
          )}
        </p>
      ) : null}
      {found.findsColleagues === false && findColleaguesUrl ? (
        <LarkFindColleaguesNote permissionsUrl={findColleaguesUrl} />
      ) : null}
    </>
  )
}

/** People with access › Add: one list of ticks. Who can ask already comes first, ticked; ticking adds
 *  and unticking takes out, once saved. */
export function BotWhoCanAskPicker({
  bot,
  service,
  onSave
}: {
  bot: Bot
  service: BotWhoCanAskService
  onSave: (changes: BotMemberChanges) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [pressed, setPressed] = useState<BotMemberTicks>(new Map())
  const { search, seen, retry } = useMemberSearch(service, query)
  const words = toSearchWords(memberSearchText(query))
  const listed = service.listed(bot.members)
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
  const { cap, full } = memberTickRoom(bot.members.length, listed.length, service.max, changes)

  const found = search.status === 'ready' ? tellNamesakesApart(search.found.members, everyone) : []
  const findsColleagues = search.status === 'ready' ? search.found.findsColleagues : undefined
  const byId = new Map(found.map((person) => [person.id, person]))
  const rows = memberTickRows({
    opened,
    listed,
    ticks,
    found,
    isOwner: (id) => id === service.ownerId || (service.otherOwnerIds?.includes(id) ?? false),
    matches: (member) => matches(member.name || member.id, words)
  })
  const shown = [...rows.first, ...rows.found.map((person) => foundAsMember(person, service.stamp))]
  const groups = [
    { heading: service.rolesHeading, kind: 'role' },
    { heading: service.groupsHeading, kind: 'group' }
  ].flatMap(({ heading, kind }) =>
    heading ? [{ heading, members: shown.filter((member) => member.kind === kind) }] : []
  )
  const grouped = new Set(groups.flatMap(({ members }) => members))
  groups.push({
    heading: service.peopleHeading,
    members: shown.filter((member) => !grouped.has(member))
  })

  const pickRow = (member: BotMember): React.JSX.Element => {
    const on = ticks.get(member.id)?.on ?? listed.some((entry) => entry.id === member.id)
    const role = member.kind === 'role' ? service.roleMeta?.(member.id) : undefined
    return (
      <CommandItem
        key={member.id}
        value={member.id}
        aria-checked={on}
        disabled={full && !on}
        onSelect={() => setPressed((now) => new Map(now).set(member.id, { member, on: !on }))}
      >
        <Checkbox checked={on} tabIndex={-1} aria-hidden className="pointer-events-none" />
        <span className="size-6 shrink-0">
          <BotMemberAvatar
            member={member}
            roleColor={byId.get(member.id)?.color ?? role?.color}
            muted={role?.deleted === true}
          />
        </span>
        <PersonLabel
          name={member.name || member.id}
          handle={byId.get(member.id)?.handle}
          wrap={member.source === 'lark'}
        />
        {member.kind === 'role' ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            {role?.deleted
              ? t('bots.discord.whoCanAsk.deletedRole', 'Deleted role')
              : t('bots.discord.whoCanAsk.roleTag', 'Discord role')}
          </span>
        ) : member.kind === 'group' ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            {t('bots.lark.whoCanAsk.groupTag', 'Group')}
          </span>
        ) : null}
      </CommandItem>
    )
  }

  const searchError = searchErrorOf(search, service)
  const note = (): React.JSX.Element | null => {
    if (words.length === 0 && service.idleHint) {
      return <PickerNote {...service.idleHint} />
    }
    if (search.status === 'loading') {
      return (
        <p role="status" className="p-3 text-sm text-muted-foreground">
          {t('bots.whoCanAsk.searching', 'Searching…')}
        </p>
      )
    }
    if (searchError) {
      return <SearchFailedRow error={searchError} onRetry={retry} />
    }
    // Only the owner was found, who isn't in the list.
    if (shown.length === 0 && found.length > 0) {
      return <PickerNote title={t('bots.whoCanAsk.allAdded', 'They can already ask')} />
    }
    // One that finds only exact usernames says so, whoever else a part of a name fits.
    if (shown.length > 0 && (found.length > 0 || !service.idleHint)) {
      return null
    }
    const { title, detail } = service.noMatch(query.trim(), findsColleagues)
    return <PickerNote title={words.length === 0 ? undefined : title} detail={detail} />
  }

  return (
    <div className="flex min-h-0 flex-col overflow-y-auto bg-popover scrollbar-sleek">
      <Command shouldFilter={false} className="h-auto min-h-0 overflow-visible">
        <CommandInput
          autoFocus
          wrapperClassName="shrink-0"
          value={query}
          onValueChange={setQuery}
          placeholder={service.searchPlaceholder}
        />
        {/* Keep at least a heading and one row readable on short windows; the wrapper scrolls past that. */}
        <CommandList className="min-h-[72px]">
          {groups.map(({ heading, members }) =>
            members.length > 0 ? (
              <CommandGroup key={heading} heading={heading}>
                {members.map(pickRow)}
              </CommandGroup>
            ) : null
          )}
          {note()}
        </CommandList>
        <div className="shrink-0 space-y-0.5 px-3 py-2 empty:hidden">
          {full ? (
            <p role="status" className="text-xs text-muted-foreground">
              {t('bots.whoCanAsk.cap', '{{count}} people is the most here.', { count: cap })}
            </p>
          ) : null}
          {search.status === 'ready' ? (
            <FoundNotes found={search.found} findColleaguesUrl={service.findColleaguesUrl} />
          ) : null}
        </div>
        {changes.added.length + changes.removed.length > 0 ? (
          <div className="flex shrink-0 justify-end border-t border-border p-2">
            <Button
              size="sm"
              onKeyDown={keepEnter}
              onClick={() =>
                onSave({ ...changes, added: tellNamesakesApart(changes.added, everyone) })
              }
            >
              {t('common.save', 'Save')}
            </Button>
          </div>
        ) : null}
      </Command>
    </div>
  )
}
