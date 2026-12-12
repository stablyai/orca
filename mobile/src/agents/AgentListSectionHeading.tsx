import { WifiOff } from 'lucide-react-native'
import { View } from 'react-native'
import { homeListStylesSheet } from '../home/home-list-styles'
import { MobileHomeSectionHeading } from '../home/MobileHomeSectionHeading'
import type { HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import type { AgentListSection } from './agent-list-model'

/** An Agents tab section's heading: its kind or desktop, and when a desktop was last seen. */
export function AgentListSectionHeading(props: {
  section: AgentListSection
  host: HostProfile | null
  nameDesktop: boolean
  first: boolean
  now: number
  /** The Done heading's "Clear": the same as Clear finished. */
  onClear?: () => void
}) {
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const t = useMobileTranslation()
  const { section } = props
  const desktop = useHostDisplay(props.host).title
  if (section.kind === 'idle') {
    return <View style={homeListStyles.headinglessGroup} />
  }
  const titles: Partial<Record<AgentListSection['kind'], string>> = {
    'needs-you': t('agents.sections.needsYou', 'Needs you'),
    failed: t('agents.sections.failed', 'Failed'),
    working: t('agents.sections.working', 'Working'),
    done: t('agents.sections.done', 'Done'),
    desktop
  }
  const counted = section.kind !== 'workspace' && section.kind !== 'project'
  const seen = section.lastSeen
  const seenAgo =
    seen?.at === undefined
      ? null
      : props.now - seen.at < 60_000
        ? null
        : formatTimeAgo(seen.at, props.now, t)
  const aside = seen
    ? seen.offline
      ? seen.at === undefined
        ? t('agents.sections.offline', 'Offline')
        : seenAgo
          ? t('agents.sections.offlineSeenAgo', 'Offline · seen {{ago}} ago', { ago: seenAgo })
          : t('agents.sections.offlineSeenJustNow', 'Offline · seen just now')
      : seenAgo
        ? t('agents.sections.seenAgo', 'Seen {{ago}} ago', { ago: seenAgo })
        : t('agents.sections.seenJustNow', 'Seen just now')
    : props.nameDesktop && (section.kind === 'workspace' || section.kind === 'project')
      ? desktop
      : undefined
  return (
    <MobileHomeSectionHeading
      title={titles[section.kind] ?? section.title ?? ''}
      count={counted ? section.rows.length : undefined}
      aside={props.onClear ? t('agents.sections.clear', 'Clear') : aside}
      asideIcon={seen?.offline ? WifiOff : undefined}
      onAsidePress={props.onClear}
      first={props.first}
    />
  )
}
