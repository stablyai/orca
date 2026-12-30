import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useRef, useState } from 'react'
import { OrcaUsageWidget } from '../../../modules/orca-usage-widget/src'
import { normalizeUsagePercentageDisplay } from '../../../../src/shared/agent-usage/display/usage-percentage-display'
import {
  setUsagePercentageDisplay,
  USAGE_PERCENTAGE_DISPLAY_KEY,
  useUsagePercentageDisplay
} from '../../accounts/usage/usage-percentage-display-preference'
import { useAppActive } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { subscribeMirroredKey } from '../../storage/mirrored-storage-keys'
import { buildAndroidUsageWidgetPayload } from './usage-widget-android-payload'
import {
  buildUsageWidgetSummary,
  parseUsageWidgetSummary,
  type UsageWidgetSummary
} from './usage-widget-summary'
import type { UsageWidgetSyncProps } from './UsageWidgetSync'

const SUMMARY_KEY = 'orca:usageWidgetSummary'

/** Hands Home's live usage to the Android widget, which never talks to a desktop itself. */
export function UsageWidgetSync({ data }: UsageWidgetSyncProps) {
  const { sortedHostCatalog: hosts, hostCatalogAuthoritative: hostsLoaded, accountsByHost } = data
  const t = useMobileTranslation()
  const display = useUsagePercentageDisplay()
  // Settings drawn by a page stores its choice without telling the app's own readers.
  useEffect(
    () =>
      subscribeMirroredKey(USAGE_PERCENTAGE_DISPLAY_KEY, (raw, source) => {
        if (source === 'page') {
          setUsagePercentageDisplay(normalizeUsagePercentageDisplay(raw))
        }
      }),
    []
  )
  // In the background the app drops its desktop connections; that says nothing about the desktops.
  const appActive = useAppActive()
  const [restored, setRestored] = useState(false)
  // The last summary built, so a desktop that goes offline keeps the numbers it last sent.
  const latest = useRef<UsageWidgetSummary | null>(null)
  const lastPayload = useRef<string | null>(null)
  // The summary last sent to storage, apart from the native write: a failed save clears it, so it is
  // retried even when the widget is current.
  const lastSaved = useRef<string | null>(null)

  // A failed read is not an empty summary: writing one would drop the offline desktops' numbers, so
  // the widget keeps what it shows and the next Home update reads again.
  const reading = useRef(false)
  useEffect(() => {
    if (!OrcaUsageWidget || restored || reading.current) {
      return
    }
    reading.current = true
    AsyncStorage.getItem(SUMMARY_KEY)
      .then((raw) => {
        latest.current = parseUsageWidgetSummary(raw, t)
        setRestored(true)
      })
      .catch(() => undefined)
      .finally(() => {
        reading.current = false
      })
  }, [restored, hosts, accountsByHost, t])

  useEffect(() => {
    // A desktop list not yet read, or whose read failed, would read as "all unpaired" and wipe the widget.
    if (!OrcaUsageWidget || !hostsLoaded || !restored || !appActive) {
      return
    }
    const summary = buildUsageWidgetSummary({
      hosts,
      liveSnapshots: accountsByHost,
      previous: latest.current,
      t
    })
    latest.current = summary
    // The widget counts times down itself, so only new content or wording needs a write.
    const payload = JSON.stringify(
      buildAndroidUsageWidgetPayload({ summary, display, paired: hosts.length > 0, t })
    )
    if (payload !== lastPayload.current) {
      try {
        OrcaUsageWidget.updateSummary(payload)
        lastPayload.current = payload
      } catch (error) {
        console.warn('Usage widget could not be updated', error)
      }
    }
    const saved = JSON.stringify(summary)
    if (saved !== lastSaved.current) {
      // Set before the write lands: a summary that changes and changes back while a save is pending
      // is saved again, so the older save can't be the one left in storage.
      lastSaved.current = saved
      AsyncStorage.setItem(SUMMARY_KEY, saved).catch(() => {
        if (lastSaved.current === saved) {
          lastSaved.current = null
        }
      })
    }
  }, [hosts, hostsLoaded, accountsByHost, restored, appActive, display, t])

  return null
}
