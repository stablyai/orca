import { useTranslate } from '@/i18n/use-translate'
import type { HotelResident } from './model/hotel-residents'
import type { HotelHostInfo } from './model/hotel-inventory'
import type { HotelMailExchange } from './model/hotel-mail'
import { HotelMailExchangeView } from './HotelMailExchangeView'
import { HOTEL_STATE_COLORS } from './office/hotel-sprites'
import { hotelReasonLabel, hotelStateLabel } from './hotel-labels'

type Props = {
  resident: HotelResident
  residents: readonly HotelResident[]
  hosts: ReadonlyMap<string, HotelHostInfo>
  exchanges: readonly HotelMailExchange[]
  onClose: () => void
  onSelect: (key: string) => void
  onOpenConversation: (resident: HotelResident) => void
}

export function HotelResidentCard({
  resident,
  residents,
  hosts,
  exchanges,
  onClose,
  onSelect,
  onOpenConversation
}: Props): React.JSX.Element {
  const t = useTranslate()
  const parent = resident.parentKey
    ? residents.find((candidate) => candidate.key === resident.parentKey)
    : undefined
  const host = hosts.get(resident.hostId)
  const mine = exchanges.filter(
    (exchange) =>
      exchange.from.residentKey === resident.key || exchange.to.residentKey === resident.key
  )
  // Its computer is not answering: there is no conversation to open there right now.
  const away = resident.retainedSince !== undefined || resident.reason === 'disconnected'
  const provider = resident.model ? `${resident.agentType} · ${resident.model}` : resident.agentType

  // The card carries the resident's host-qualified pane and state, so a check can compare the
  // Hotel with what each host independently reports.
  return (
    <aside
      data-hotel-card=""
      data-hotel-resident-pane={`${resident.hostId}|${resident.reveal.tabId}:${resident.reveal.leafId ?? ''}`}
      data-hotel-resident-state={resident.state}
      aria-label={t('hotel.card.label', 'Resident details')}
    >
      <div data-hotel-card-head="">
        <span data-hotel-card-name="" title={resident.fullName}>
          {resident.name}
        </span>
        <button
          type="button"
          data-hotel-button=""
          data-hotel-icon-button=""
          aria-label={t('hotel.card.close', 'Close details')}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div data-hotel-card-state="">
        <span data-hotel-dot="" style={{ background: HOTEL_STATE_COLORS[resident.state] }} />
        <b>{hotelStateLabel(t, resident.state)}</b>
        {resident.verdict ? (
          <span data-hotel-card-verdict="">
            {resident.verdict === 'failed'
              ? t('hotel.verdict.failed', 'last turn failed')
              : resident.verdict === 'interrupted'
                ? t('hotel.verdict.interrupted', 'last turn interrupted')
                : t('hotel.verdict.unconfirmed', 'last turn unconfirmed')}
          </span>
        ) : null}
      </div>
      <p data-hotel-card-reason="">{hotelReasonLabel(t, resident.reason)}</p>
      <dl data-hotel-card-facts="">
        {resident.task ? (
          <>
            <dt>{t('hotel.card.task', 'Task')}</dt>
            <dd data-hotel-card-task="">{resident.task}</dd>
          </>
        ) : null}
        {resident.activity ? (
          <>
            <dt>{t('hotel.card.activity', 'Now')}</dt>
            <dd data-hotel-card-activity="">{resident.activity}</dd>
          </>
        ) : null}
        {resident.bot ? (
          <>
            <dt>{t('hotel.card.bot', 'Bot')}</dt>
            <dd>{resident.bot.name}</dd>
          </>
        ) : null}
        <dt>{t('hotel.card.provider', 'Agent')}</dt>
        <dd>{provider}</dd>
        <dt>{t('hotel.card.project', 'Project')}</dt>
        <dd>{resident.projectName}</dd>
        <dt>{t('hotel.card.worktree', 'Workspace')}</dt>
        <dd>{resident.worktreeName}</dd>
        <dt>{t('hotel.card.computer', 'Computer')}</dt>
        <dd>{host?.label ?? resident.hostId}</dd>
        {resident.kind === 'subagent' || parent ? (
          <>
            <dt>{t('hotel.card.parent', 'Working for')}</dt>
            <dd>
              {parent ? (
                <button type="button" data-hotel-link="" onClick={() => onSelect(parent.key)}>
                  {parent.name}
                </button>
              ) : (
                t('hotel.card.parentUnknown', 'not in the Hotel')
              )}
            </dd>
          </>
        ) : null}
        {resident.paneCount > 1 ? (
          <>
            <dt>{t('hotel.card.panes', 'Shown in')}</dt>
            <dd>{t('hotel.card.paneCount', '{{count}} panes', { count: resident.paneCount })}</dd>
          </>
        ) : null}
      </dl>
      {mine.length > 0 ? (
        <section data-hotel-card-mail="" aria-label={t('hotel.card.mail', 'Live mail')}>
          <h3>{t('hotel.card.mail', 'Live mail')}</h3>
          {mine.map((exchange) => (
            <HotelMailExchangeView
              key={exchange.id}
              exchange={exchange}
              residents={residents}
              hosts={hosts}
              onSelect={onSelect}
            />
          ))}
          <p data-hotel-mail-note="">
            {t(
              'hotel.mail.storedNote',
              'Stored in the mailbox. That does not mean it was read or acted on.'
            )}
          </p>
        </section>
      ) : null}
      <button
        type="button"
        data-hotel-button=""
        data-hotel-button-primary=""
        disabled={away}
        title={away ? t('hotel.card.openAway', 'Its computer is not answering.') : undefined}
        onClick={() => onOpenConversation(resident)}
      >
        {t('hotel.card.open', 'Open conversation')}
      </button>
    </aside>
  )
}
