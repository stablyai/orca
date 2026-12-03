import { useTranslate } from '@/i18n/use-translate'
import type { HotelResident } from './model/hotel-residents'
import type { HotelHostInfo } from './model/hotel-inventory'
import type { HotelMailExchange } from './model/hotel-mail'
import { HotelMailExchangeView } from './HotelMailExchangeView'

type Props = {
  exchange: HotelMailExchange
  residents: readonly HotelResident[]
  hosts: ReadonlyMap<string, HotelHostInfo>
  onClose: () => void
  onSelect: (key: string) => void
}

/** A clicked mail bubble, for as long as its exchange is live; it goes when the exchange expires. */
export function HotelExchangeCard(props: Props): React.JSX.Element {
  const t = useTranslate()
  return (
    <aside data-hotel-card="" aria-label={t('hotel.exchange.label', 'Live mail details')}>
      <div data-hotel-card-head="">
        <span data-hotel-card-name="">{t('hotel.card.mail', 'Live mail')}</span>
        <button
          type="button"
          data-hotel-button=""
          data-hotel-icon-button=""
          aria-label={t('hotel.card.close', 'Close details')}
          onClick={props.onClose}
        >
          ×
        </button>
      </div>
      <section data-hotel-card-mail="">
        <HotelMailExchangeView
          exchange={props.exchange}
          residents={props.residents}
          hosts={props.hosts}
          onSelect={props.onSelect}
        />
        <p data-hotel-mail-note="">
          {t(
            'hotel.mail.storedNote',
            'Stored in the mailbox. That does not mean it was read or acted on.'
          )}
        </p>
      </section>
    </aside>
  )
}
