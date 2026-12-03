import { useId, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { HotelResident, HotelState } from './model/hotel-residents'
import type { HotelHostInfo } from './model/hotel-inventory'
import type { HotelMailState } from './model/hotel-mail'
import type { HotelSeatingState } from '../../../../shared/hotel/hotel-seating-state'
import { layoutHotelOffice } from './model/hotel-office-layout'
import { hotelBotFilterKey, hotelFilterOptions } from './model/hotel-filter-options'
import { HotelOfficeCanvas, type HotelOfficeHandle } from './office/HotelOfficeCanvas'
import { HOTEL_STATE_COLORS } from './office/hotel-sprites'
import { HOTEL_STATE_ORDER, hotelStateLabel } from './hotel-labels'
import { HotelResidentCard } from './HotelResidentCard'
import { HotelExchangeCard } from './HotelExchangeCard'
import { HotelSourcesStrip } from './HotelSourcesStrip'
import { HostCombobox } from '../host-picker/HostCombobox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { PortalContainerContext } from '@/components/ui/portal-container-context'
import type { HotelMailHostStatus } from './use-hotel-mail'
import './hotel.css'

export type HotelOfficeProps = {
  residents: readonly HotelResident[]
  hosts: ReadonlyMap<string, HotelHostInfo>
  seating: HotelSeatingState
  zoneNames: ReadonlyMap<string, string>
  /** Residents put to sleep, not shown by default. */
  asleep: number
  mail: HotelMailState
  mailStatus: ReadonlyMap<string, HotelMailHostStatus>
  running: boolean
  /** The OS asks for reduced motion; the office starts from it. */
  prefersReducedMotion: boolean
  onOpenConversation: (resident: HotelResident) => void
}

type Filters = { project: string; bot: string; host: string }
const ALL = ''
/** The menus' "all" choice: never empty (cmdk and Radix read empty as none); no filter key is `*`. */
const ANY = '*'

export function HotelOffice(props: HotelOfficeProps): React.JSX.Element {
  const t = useTranslate()
  const officeRef = useRef<HotelOfficeHandle>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [selectedExchangeId, setSelectedExchangeId] = useState<string | null>(null)
  const [cursorKey, setCursorKey] = useState<string | null>(null)
  const [menuHost, setMenuHost] = useState<HTMLDivElement | null>(null)
  const captionId = useId()
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState<Filters>({ project: ALL, bot: ALL, host: ALL })
  const [motionChoice, setMotionChoice] = useState<'auto' | 'full' | 'reduced'>('auto')
  const reducedMotion =
    motionChoice === 'reduced' || (motionChoice === 'auto' && props.prefersReducedMotion)
  const locateIndex = useRef(0)

  const cursorResident = props.residents.find((resident) => resident.key === cursorKey) ?? null

  const layout = useMemo(
    () => layoutHotelOffice(props.residents, props.seating, props.zoneNames),
    [props.residents, props.seating, props.zoneNames]
  )

  const counts = useMemo(() => {
    const byState = new Map<HotelState, number>()
    for (const resident of props.residents) {
      byState.set(resident.state, (byState.get(resident.state) ?? 0) + 1)
    }
    return byState
  }, [props.residents])

  const options = useMemo(
    () => hotelFilterOptions(props.residents, props.hosts, props.zoneNames),
    [props.residents, props.hosts, props.zoneNames]
  )
  const hostOptions = useMemo(
    () => [
      { id: ANY, label: t('hotel.filter.allComputers', 'All computers') },
      ...options.hosts.map(([id, label]) => ({ id, label }))
    ],
    [options.hosts, t]
  )

  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    if (!needle && !filters.project && !filters.bot && !filters.host) {
      return null
    }
    const keys = new Set<string>()
    for (const resident of props.residents) {
      if (filters.project && `${resident.hostId}|${resident.projectId}` !== filters.project) {
        continue
      }
      if (filters.bot && hotelBotFilterKey(resident) !== filters.bot) {
        continue
      }
      if (filters.host && resident.hostId !== filters.host) {
        continue
      }
      if (needle) {
        const haystack = [
          resident.name,
          resident.task ?? '',
          resident.projectName,
          resident.worktreeName,
          resident.bot?.name ?? '',
          resident.agentType
        ]
          .join('\n')
          .toLocaleLowerCase()
        if (!haystack.includes(needle)) {
          continue
        }
      }
      keys.add(resident.key)
    }
    return keys
  }, [props.residents, query, filters])

  const needsYou = useMemo(
    () =>
      props.residents
        .filter((resident) => resident.state === 'needs-you')
        .sort((a, b) => (a.key < b.key ? -1 : 1)),
    [props.residents]
  )

  const selected = selectedKey
    ? (props.residents.find((resident) => resident.key === selectedKey) ?? null)
    : null

  // An inspected exchange shows only while it is live; when it expires, so does its card.
  const selectedExchange = selectedExchangeId
    ? (props.mail.exchanges.find((exchange) => exchange.id === selectedExchangeId) ?? null)
    : null

  const select = (key: string | null): void => {
    setSelectedExchangeId(null)
    setSelectedKey(key)
  }
  const selectExchange = (id: string): void => {
    setSelectedKey(null)
    setSelectedExchangeId(id)
  }
  const locate = (resident: HotelResident): void => {
    select(resident.key)
    officeRef.current?.focus(resident.key)
  }
  const matchList = matches ? props.residents.filter((resident) => matches.has(resident.key)) : []

  return (
    <div data-hotel-root="" data-hotel="">
      <div
        data-hotel-toolbar=""
        role="toolbar"
        aria-label={t('hotel.toolbar.label', 'Hotel controls')}
      >
        <div data-hotel-brand="">
          <span data-hotel-brand-mark="" aria-hidden="true" />
          {t('hotel.title', 'Hotel')}
          <span data-hotel-count="">
            {t('hotel.count.residents', '{{count}} here', { count: props.residents.length })}
          </span>
          {props.asleep > 0 ? (
            <span data-hotel-asleep="">
              {t('hotel.count.asleep', '{{count}} asleep, hidden', { count: props.asleep })}
            </span>
          ) : null}
        </div>
        <div data-hotel-states="" aria-label={t('hotel.counts.label', 'Residents by state')}>
          {HOTEL_STATE_ORDER.map((state) => (
            <span
              key={state}
              data-hotel-state-chip=""
              title={hotelStateLabel(t, state)}
              data-empty={!counts.get(state) || undefined}
            >
              <span data-hotel-dot="" style={{ background: HOTEL_STATE_COLORS[state] }} />
              <span data-hotel-state-label="">{hotelStateLabel(t, state)}</span>{' '}
              <b>{counts.get(state) ?? 0}</b>
            </span>
          ))}
        </div>
        <div data-hotel-search="">
          <input
            type="search"
            value={query}
            placeholder={t('hotel.search.placeholder', 'Find a resident')}
            aria-label={t('hotel.search.label', 'Find a resident')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !isImeOwnedKeyboardEvent(event) &&
                matchList.length > 0
              ) {
                const next = matchList[locateIndex.current % matchList.length]
                locateIndex.current += 1
                locate(next)
              }
            }}
          />
          {matches ? (
            <span data-hotel-match-count="">
              {t('hotel.search.matches', 'Matches: {{count}}', { count: matches.size })}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          data-hotel-button=""
          data-hotel-button-attention=""
          disabled={needsYou.length === 0}
          onClick={() => {
            const next = needsYou[locateIndex.current % needsYou.length]
            locateIndex.current += 1
            if (next) {
              locate(next)
            }
          }}
        >
          {t('hotel.locate.needsYou', 'Find who needs you ({{count}})', { count: needsYou.length })}
        </button>
        <PortalContainerContext value={menuHost}>
          <div data-hotel-filters="">
            <Select
              value={filters.project || ANY}
              onValueChange={(project) =>
                setFilters({ ...filters, project: project === ANY ? ALL : project })
              }
            >
              <SelectTrigger aria-label={t('hotel.filter.project', 'Project')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value={ANY}>{t('hotel.filter.allProjects', 'All projects')}</SelectItem>
                {options.projects.map(([id, name]) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={filters.bot || ANY}
              onValueChange={(bot) => setFilters({ ...filters, bot: bot === ANY ? ALL : bot })}
            >
              <SelectTrigger aria-label={t('hotel.filter.bot', 'Bot')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value={ANY}>{t('hotel.filter.allBots', 'All bots')}</SelectItem>
                {options.bots.map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <HostCombobox
              ariaLabel={t('hotel.filter.computer', 'Computer')}
              value={filters.host || ANY}
              onChange={(host) => setFilters({ ...filters, host: host === ANY ? ALL : host })}
              options={hostOptions}
            />
          </div>
        </PortalContainerContext>
        <div data-hotel-view-controls="">
          <button type="button" data-hotel-button="" onClick={() => officeRef.current?.fit()}>
            {t('hotel.view.fit', 'Fit everyone')}
          </button>
          <button
            type="button"
            data-hotel-button=""
            data-hotel-icon-button=""
            aria-label={t('hotel.view.zoomOut', 'Zoom out')}
            onClick={() => officeRef.current?.zoomBy(0.8)}
          >
            −
          </button>
          <button
            type="button"
            data-hotel-button=""
            data-hotel-icon-button=""
            aria-label={t('hotel.view.zoomIn', 'Zoom in')}
            onClick={() => officeRef.current?.zoomBy(1.25)}
          >
            +
          </button>
          <button
            type="button"
            data-hotel-button=""
            aria-pressed={reducedMotion}
            onClick={() => setMotionChoice(reducedMotion ? 'full' : 'reduced')}
          >
            {reducedMotion
              ? t('hotel.motion.reduced', 'Motion: reduced')
              : t('hotel.motion.full', 'Motion: on')}
          </button>
        </div>
      </div>
      <HotelSourcesStrip
        residents={props.residents}
        hosts={props.hosts}
        mailStatus={props.mailStatus}
      />
      <div data-hotel-stage="">
        <HotelOfficeCanvas
          ref={officeRef}
          layout={layout}
          residents={props.residents}
          exchanges={props.mail.exchanges}
          reducedMotion={reducedMotion}
          running={props.running}
          selectedKey={selectedKey}
          matches={matches}
          onSelect={select}
          onCursor={setCursorKey}
          captionId={captionId}
          onSelectExchange={selectExchange}
          exchangeLabel={(exchange) => {
            const nameOf = (key: string | undefined, address: string): string =>
              props.residents.find((resident) => resident.key === key)?.name ?? address
            return t('hotel.exchanges.item', 'Mail from {{from}} to {{to}}, {{count}} seen', {
              from: nameOf(exchange.from.residentKey, exchange.from.address),
              to: nameOf(exchange.to.residentKey, exchange.to.address),
              count: exchange.count
            })
          }}
          label={t('hotel.office.label', 'The Hotel office: {{count}} agents at their desks', {
            count: props.residents.length
          })}
        />
        {/* Keyboard users move a visible cursor between residents; this caption names who it is on
            and is announced as it moves. Hidden (not focusable) while the canvas lacks focus. */}
        <p
          id={captionId}
          data-hotel-keyboard-caption=""
          aria-live="polite"
          hidden={cursorResident === null}
        >
          {cursorResident ? (
            <b>
              {t('hotel.residents.item', '{{name}}, {{state}}', {
                name: cursorResident.name,
                state: hotelStateLabel(t, cursorResident.state)
              })}
            </b>
          ) : null}{' '}
          <span>
            {t(
              'hotel.keyboard.help',
              'Arrows move between residents, Enter opens details, Shift and arrows pan.'
            )}
          </span>
        </p>
        {props.residents.length === 0 ? (
          <div data-hotel-empty="">
            <p data-hotel-empty-title="">{t('hotel.empty.title', 'The Hotel is quiet')}</p>
            <p>
              {t(
                'hotel.empty.body',
                'Agents you run in any workspace, on this computer or a paired one, check in here on their own.'
              )}
            </p>
          </div>
        ) : null}
        {selected ? (
          <HotelResidentCard
            resident={selected}
            residents={props.residents}
            hosts={props.hosts}
            exchanges={props.mail.exchanges}
            onClose={() => select(null)}
            onSelect={(key) => {
              const resident = props.residents.find((candidate) => candidate.key === key)
              if (resident) {
                locate(resident)
              }
            }}
            onOpenConversation={props.onOpenConversation}
          />
        ) : null}
        {selectedExchange ? (
          <HotelExchangeCard
            exchange={selectedExchange}
            residents={props.residents}
            hosts={props.hosts}
            onClose={() => setSelectedExchangeId(null)}
            onSelect={(key) => {
              const resident = props.residents.find((candidate) => candidate.key === key)
              if (resident) {
                locate(resident)
              }
            }}
          />
        ) : null}
      </div>
      {/* Menus open here, inside the Hotel, so they are drawn in its pixel style. */}
      <div ref={setMenuHost} data-hotel-menus="" />
    </div>
  )
}
