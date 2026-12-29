import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { useIntlLocale } from '@/i18n/use-translate'
import { useNowSnapshot } from '@/lib/window-activity/use-now'

/** `children` puts the time into a sentence without re-rendering the page around it. */
export function RelativeTimeLabel({
  at,
  children
}: {
  at: string
  children?: (time: string) => string
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  // The shared clock can trail a just-fetched item, so read the real time on each tick.
  const time = useNowSnapshot(60_000, () => formatUiRelativeTimeFromDate(at, undefined, intlLocale))
  return <>{children ? children(time) : time}</>
}
