import {
  setUsagePercentageDisplay,
  useUsagePercentageDisplay
} from '../../accounts/usage/usage-percentage-display-preference'
import {
  MobileSegmentedControl,
  type MobileSegment
} from '../../components/controls/MobileSegmentedControl'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import type { HomeUsageSection } from './home-usage-cards'
import { mobileHomeUsageStylesSheet } from './mobile-home-usage-styles'
import type { UsagePercentageDisplay } from '../../../../src/shared/agent-usage/display/usage-percentage-display'
import { getUsageWindowSections } from '../../../../src/shared/agent-usage/display/usage-provider-windows'

export function hasPercentageUsageMeter(sections: readonly HomeUsageSection[]): boolean {
  return sections.some((section) =>
    section.cards.some(
      (card) =>
        card.metered &&
        (card.managedProvider ||
          (card.limits != null &&
            getUsageWindowSections(card.limits).some((window) => window.window !== null)))
    )
  )
}

export function MobileHomeUsageDisplayToggle({ first }: { first: boolean }) {
  const styles = useThemedStyles(mobileHomeUsageStylesSheet)
  const t = useMobileTranslation()
  const display = useUsagePercentageDisplay()
  const segments: readonly MobileSegment<UsagePercentageDisplay>[] = [
    { value: 'used', label: t('settings.appearance.usage.used', 'Used') },
    { value: 'remaining', label: t('settings.appearance.usage.remaining', 'Remaining') }
  ]
  return (
    <MobileSegmentedControl
      segments={segments}
      selected={display}
      onSelect={setUsagePercentageDisplay}
      accessibilityLabel={t('settings.appearance.usage.heading', 'Usage percentages')}
      fill
      onSheet
      testIDPrefix="home-usage-display-"
      style={first ? styles.displayToggleFirst : styles.displayToggle}
    />
  )
}
