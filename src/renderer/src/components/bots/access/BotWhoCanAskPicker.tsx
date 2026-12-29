import React, { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BOT_MAX_MEMBERS, type Bot, type BotMember } from '../../../../../shared/bot-types'
import {
  foundAsMember,
  tellNamesakesApart,
  type BotPersonFound,
  type BotPeopleFound
} from '../../../../../shared/bots/access/bot-people-found'
import { memberSearchText } from '../../../../../shared/bots/access/bot-member-search-text'
import { BotMemberAvatar, BotOwnerAvatar } from '../connectors/bot-connector-people'
import { LarkFindColleaguesNote } from '../lark/LarkFindColleaguesNote'
import type { BotWhoCanAskService } from './BotWhoCanAskList'

const SEARCH_DEBOUNCE_MS = 250

type Search =
  | { status: 'loading' }
  | { status: 'ready'; found: BotPeopleFound }
  | { status: 'failed'; error: string }

/** One connector's people for `query`, debounced; the Share dialog's Add field searches with it too. */
export function useMemberSearch(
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

const matches = (name: string, needle: string): boolean =>
  needle === '' || name.toLowerCase().normalize('NFC').includes(needle.normalize('NFC'))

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

function PickerNote({ title, detail }: { title: string; detail: string }): React.JSX.Element {
  return (
    <div role="status" className="px-6 py-6 text-center text-sm text-muted-foreground">
      <p className="text-foreground">{title}</p>
      <p className="mt-1 text-xs">{detail}</p>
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

function SearchFailedRow(p: { error: string; onRetry: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="alert" className="flex items-center gap-2 p-3 text-sm">
      <span className="min-w-0 flex-1 text-destructive">{p.error}</span>
      <Button size="xs" variant="outline" onClick={p.onRetry}>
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

/** People with access › Add: tick people found in this row's workspace, then add them together.
 *  Those who already have access stay listed, greyed, so a search for them never looks empty. */
export function BotWhoCanAskPicker({
  bot,
  service,
  owner,
  onPicked
}: {
  bot: Bot
  service: BotWhoCanAskService
  /** How the owner row names the owner: You, or their name there. */
  owner: string
  onPicked: (picked: BotMember[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [ticked, setTicked] = useState<BotMember[]>([])
  const { search, seen, retry } = useMemberSearch(service, query)
  const needle = memberSearchText(query).toLowerCase()
  const listed = service.listed(bot.members)
  const added = new Set(listed.map((member) => member.id))
  // Against everyone seen so far, so a name told apart once stays so until it is saved.
  const everyone = [...seen.values(), ...listed, ...ticked]
  const picked = tellNamesakesApart(ticked, everyone)
  const full =
    bot.members.length + picked.length >= BOT_MAX_MEMBERS ||
    added.size + picked.length >= service.max
  const isPicked = (id: string): boolean => picked.some((entry) => entry.id === id)
  const toggle = (member: BotMember): void =>
    setTicked((current) =>
      isPicked(member.id) ? current.filter((entry) => entry.id !== member.id) : [...current, member]
    )

  const found = search.status === 'ready' ? tellNamesakesApart(search.found.members, everyone) : []
  const findsColleagues = search.status === 'ready' ? search.found.findsColleagues : undefined
  const handles = new Map(found.map((person) => [person.id, person.handle]))
  const colors = new Map(found.map((person) => [person.id, person.color]))
  const isOwner = (id: string): boolean =>
    id === service.ownerId || (service.otherOwnerIds?.includes(id) ?? false)
  const addable = found.filter((person) => !added.has(person.id) && !isOwner(person.id))
  const addableRoles = service.rolesHeading ? addable.filter((person) => person.role) : []
  const addableGroups = service.groupsHeading ? addable.filter((person) => person.group) : []
  const addablePeople = addable.filter(
    (person) => !(service.rolesHeading && person.role) && !(service.groupsHeading && person.group)
  )
  const withAccess = listed.filter(
    (member) => matches(member.name || member.id, needle) || found.some((p) => p.id === member.id)
  )
  const ownerShown = needle === '' || found.some((person) => isOwner(person.id))
  const idle = needle === '' ? service.idleHint : undefined
  const roleTag = t('bots.discord.whoCanAsk.roleTag', 'Discord role')
  const groupTag = t('bots.lark.whoCanAsk.groupTag', 'Group')

  const pickRow = (member: BotMember, handle?: string, color?: number): React.JSX.Element => {
    const on = isPicked(member.id)
    return (
      <CommandItem
        key={member.id}
        value={member.id}
        aria-checked={on}
        disabled={full && !on}
        onSelect={() => toggle(member)}
      >
        <Checkbox checked={on} tabIndex={-1} aria-hidden className="pointer-events-none" />
        <span className="size-6 shrink-0">
          <BotMemberAvatar
            member={member}
            roleColor={color ?? service.roleMeta?.(member.id)?.color}
          />
        </span>
        <PersonLabel
          name={member.name || member.id}
          handle={handle}
          wrap={member.source === 'lark'}
        />
        {member.kind === 'role' ? (
          <span className="shrink-0 text-xs text-muted-foreground">{roleTag}</span>
        ) : member.kind === 'group' ? (
          <span className="shrink-0 text-xs text-muted-foreground">{groupTag}</span>
        ) : null}
      </CommandItem>
    )
  }
  // Ticked people the current search no longer shows stay on top, so the footer's count is on screen.
  const offScreen = picked.filter((member) => !addable.some((person) => person.id === member.id))
  const selectedGroup =
    offScreen.length > 0 ? (
      <CommandGroup heading={t('bots.whoCanAsk.selectedHeading', 'Selected')}>
        {offScreen.map((member) => pickRow(member))}
      </CommandGroup>
    ) : null

  const searchError = searchErrorOf(search, service)
  const failedRow = searchError ? <SearchFailedRow error={searchError} onRetry={retry} /> : null

  const peopleGroup = idle ? (
    <PickerNote title={idle.title} detail={idle.detail} />
  ) : search.status === 'loading' ? (
    <p role="status" className="p-3 text-sm text-muted-foreground">
      {t('bots.whoCanAsk.searching', 'Searching…')}
    </p>
  ) : addableRoles.length > 0 || addableGroups.length > 0 || addablePeople.length > 0 ? (
    <>
      {addableRoles.length > 0 && service.rolesHeading ? (
        <CommandGroup heading={service.rolesHeading}>
          {addableRoles.map((role) =>
            pickRow(foundAsMember(role, service.stamp), role.handle, role.color)
          )}
        </CommandGroup>
      ) : null}
      {addableGroups.length > 0 && service.groupsHeading ? (
        <CommandGroup heading={service.groupsHeading}>
          {addableGroups.map((group) => pickRow(foundAsMember(group, service.stamp), group.handle))}
        </CommandGroup>
      ) : null}
      {addablePeople.length > 0 ? (
        <CommandGroup heading={service.peopleHeading}>
          {addablePeople.map((person) =>
            pickRow(foundAsMember(person, service.stamp), person.handle, person.color)
          )}
        </CommandGroup>
      ) : null}
      {failedRow}
    </>
  ) : withAccess.length === 0 && !ownerShown && !failedRow ? (
    <PickerNote {...service.noMatch(query.trim(), findsColleagues)} />
  ) : (
    failedRow
  )

  const hasAccessLabel = t('bots.whoCanAsk.canAsk', 'Can ask')
  const accessGroup =
    withAccess.length > 0 || ownerShown ? (
      <CommandGroup heading={hasAccessLabel}>
        {ownerShown ? (
          <CommandItem value="owner" disabled>
            <span className="size-4 shrink-0" />
            <span className="size-6 shrink-0">
              <BotOwnerAvatar />
            </span>
            <PersonLabel name={owner} handle={t('bots.whoCanAsk.owner', 'Owner')} />
            <span className="text-xs text-muted-foreground">{hasAccessLabel}</span>
          </CommandItem>
        ) : null}
        {withAccess.map((member) => (
          <CommandItem key={member.id} value={`listed:${member.id}`} disabled>
            <span className="size-4 shrink-0" />
            <span className="size-6 shrink-0">
              <BotMemberAvatar
                member={member}
                roleColor={colors.get(member.id) ?? service.roleMeta?.(member.id)?.color}
                muted={member.kind === 'role' && service.roleMeta?.(member.id)?.deleted === true}
              />
            </span>
            <PersonLabel
              name={member.name || member.id}
              handle={handles.get(member.id)}
              wrap={member.source === 'lark'}
            />
            <span className="text-xs text-muted-foreground">{hasAccessLabel}</span>
          </CommandItem>
        ))}
      </CommandGroup>
    ) : null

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
          {selectedGroup}
          {selectedGroup && peopleGroup ? <CommandSeparator className="mx-0" /> : null}
          {peopleGroup}
          {(selectedGroup || peopleGroup) && accessGroup ? (
            <CommandSeparator className="mx-0" />
          ) : null}
          {accessGroup}
        </CommandList>
        <div className="shrink-0 space-y-0.5 px-3 py-2">
          <p className="text-xs text-muted-foreground tabular-nums">
            {t('bots.whoCanAsk.addedCount', '{{count}} of {{max}} added', {
              count: added.size + picked.length,
              max: service.max
            })}
          </p>
          {search.status === 'ready' ? (
            <FoundNotes found={search.found} findColleaguesUrl={service.findColleaguesUrl} />
          ) : null}
        </div>
        {picked.length > 0 ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border p-2 pl-3">
            <span className="text-xs text-muted-foreground">
              {t('bots.whoCanAsk.selected', '{{count}} selected', {
                count: picked.length
              })}
            </span>
            <Button size="sm" onClick={() => onPicked(picked)}>
              {picked.some((m) => m.kind === 'role')
                ? picked.length === 1
                  ? t('bots.discord.whoCanAsk.addOneRole', 'Add 1 role')
                  : t('bots.discord.whoCanAsk.addSelected', 'Add {{count}}', {
                      count: picked.length
                    })
                : picked.some((m) => m.kind === 'group')
                  ? picked.length === 1
                    ? t('bots.lark.whoCanAsk.addOneGroup', 'Add 1 group')
                    : picked.every((m) => m.kind === 'group')
                      ? t('bots.lark.whoCanAsk.addManyGroups', 'Add {{count}} groups', {
                          count: picked.length
                        })
                      : t('bots.whoCanAsk.addSelected', 'Add {{count}}', {
                          count: picked.length
                        })
                  : picked.length === 1
                    ? t('bots.whoCanAsk.addOne', 'Add 1 person')
                    : t('bots.whoCanAsk.addMany', 'Add {{count}} people', {
                        count: picked.length
                      })}
            </Button>
          </div>
        ) : null}
      </Command>
    </div>
  )
}
