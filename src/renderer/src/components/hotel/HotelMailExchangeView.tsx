import { useTranslate } from '@/i18n/use-translate'
import type { HotelResident } from './model/hotel-residents'
import type { HotelHostInfo } from './model/hotel-inventory'
import type { HotelMailEnd, HotelMailExchange } from './model/hotel-mail'
import { HOTEL_MAIL_BODY_MAX_CHARS } from '../../../../shared/orchestration/hotel/hotel-mail-traffic'

type Props = {
  exchange: HotelMailExchange
  residents: readonly HotelResident[]
  hosts: ReadonlyMap<string, HotelHostInfo>
  onSelect: (key: string) => void
}

/** One live exchange as observed: who to whom, how many, and the latest messages' real content. */
export function HotelMailExchangeView({
  exchange,
  residents,
  hosts,
  onSelect
}: Props): React.JSX.Element {
  const t = useTranslate()
  const party = (end: HotelMailEnd): React.JSX.Element | string => {
    const resident = end.residentKey
      ? residents.find((candidate) => candidate.key === end.residentKey)
      : undefined
    if (resident) {
      return (
        <button type="button" data-hotel-link="" onClick={() => onSelect(resident.key)}>
          {resident.name}
        </button>
      )
    }
    const host = end.hostId ? hosts.get(end.hostId)?.label : undefined
    if (host) {
      return t('hotel.mail.onHost', '{{address}} on {{host}}, not in the Hotel', {
        address: end.address,
        host
      })
    }
    return end.elsewhere
      ? t('hotel.mail.elsewhere', '{{address}} on another server', { address: end.address })
      : t('hotel.mail.unobserved', '{{address}}, not in the Hotel', { address: end.address })
  }
  const shown = exchange.messages.length
  return (
    <div data-hotel-mail-exchange="">
      <p data-hotel-mail-route="">
        {party(exchange.from)} → {party(exchange.to)}
        {exchange.count > 1 ? <b> ×{exchange.count}</b> : null}
      </p>
      {exchange.count > shown ? (
        <p data-hotel-mail-note="">
          {t('hotel.mail.latestOf', 'Showing the latest {{shown}} of {{count}} seen.', {
            shown,
            count: exchange.count
          })}
        </p>
      ) : null}
      {exchange.messages.map((message) => (
        <div key={message.id} data-hotel-mail-message="">
          <p data-hotel-mail-subject="">
            <span data-hotel-mail-type="">{message.type}</span> {message.subject}
          </p>
          {/* The whole retained body, in a bounded box that scrolls (by keyboard too). It lives only
              as long as the live exchange; nothing here is kept as history. */}
          {message.body ? (
            <div
              data-hotel-mail-body=""
              role="region"
              tabIndex={0}
              aria-label={t('hotel.mail.body', 'Message text: {{subject}}', {
                subject: message.subject
              })}
            >
              {message.body}
            </div>
          ) : null}
          {message.truncated ? (
            <p data-hotel-mail-note="" data-hotel-mail-truncated="">
              {t('hotel.mail.truncated', 'Shortened to the first {{count}} characters.', {
                count: HOTEL_MAIL_BODY_MAX_CHARS
              })}
            </p>
          ) : null}
        </div>
      ))}
    </div>
  )
}
