import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { HotelResident } from './model/hotel-residents'
import type { HotelHostInfo } from './model/hotel-inventory'
import type { HotelMailHostStatus } from './use-hotel-mail'

type Props = {
  residents: readonly HotelResident[]
  hosts: ReadonlyMap<string, HotelHostInfo>
  mailStatus: ReadonlyMap<string, HotelMailHostStatus>
}

/** What the Hotel cannot currently see, per computer, in a strip above the office that never covers
 *  it: computers not answering (with or without anyone last seen there) and mail not observed. An
 *  empty office or an absent envelope is only as true as this coverage. */
export function HotelSourcesStrip({
  residents,
  hosts,
  mailStatus
}: Props): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(true)
  const lines: { id: string; text: string }[] = []
  for (const host of hosts.values()) {
    if (!host.available) {
      const lastSeen = residents.filter((resident) => resident.hostId === host.id).length
      lines.push({
        id: `host:${host.id}`,
        text:
          lastSeen > 0
            ? t(
                'hotel.sources.hostLastSeen',
                '{{host}} is not answering. Showing {{count}} last seen there, state unknown.',
                { host: host.label, count: lastSeen }
              )
            : t(
                'hotel.sources.hostNoneSeen',
                '{{host}} is not answering. Nobody has been seen there yet.',
                { host: host.label }
              )
      })
    }
  }
  const unobserved = new Map<HotelMailHostStatus, string[]>()
  for (const [hostId, status] of mailStatus) {
    if (status !== 'live') {
      const label = hosts.get(hostId)?.label ?? hostId
      unobserved.set(status, [...(unobserved.get(status) ?? []), label])
    }
  }
  for (const [status, labels] of unobserved) {
    lines.push({ id: `mail:${status}`, text: mailLine(t, status, labels.join(', ')) })
  }
  if (lines.length === 0) {
    return null
  }
  return (
    <div data-hotel-sources="" data-open={open || undefined} aria-live="polite">
      <button
        type="button"
        data-hotel-sources-toggle=""
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {t('hotel.sources.title', 'Not fully observed ({{count}})', { count: lines.length })}
      </button>
      {open ? (
        <ul data-hotel-sources-list="">
          {lines.map((line) => (
            <li key={line.id} data-hotel-notice="">
              {line.text}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function mailLine(
  t: ReturnType<typeof useTranslate>,
  status: HotelMailHostStatus,
  hosts: string
): string {
  switch (status) {
    case 'connecting':
      return t('hotel.sources.mailConnecting', 'Mail on {{hosts}}: connecting, not yet observed.', {
        hosts
      })
    case 'unsupported':
      return t(
        'hotel.sources.mailUnsupported',
        'Mail on {{hosts}} is not observable: that Orca has no mail stream.',
        { hosts }
      )
    case 'refused':
      return t('hotel.sources.mailRefused', '{{hosts}} does not share its mail with this window.', {
        hosts
      })
    case 'unavailable':
      return t('hotel.sources.mailUnavailable', 'Mail on {{hosts}} cannot be observed right now.', {
        hosts
      })
    case 'live':
      return ''
  }
}
