import { memo } from 'react'
import { Pin } from 'lucide-react-native'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'
import { MobileRepoIcon } from '../../components/icons/MobileRepoIcon'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { ChevronDownGlyph } from '../../ui/glyphs'
import { ICON_STROKE, Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { Section } from '../../worktree/workspace-list/workspace-list-types'
import type { RepoLook } from '../catalog/host-repo-looks'
import { HostPendingCreationRow } from './host-pending-creation-row'
import { projectGroupHeaderIndent } from '../../worktree/project-sections/project-group-indent'

// Takes the header's own fields, not the section, so a poll that rebuilds sections skips unchanged headers.
export const HostSectionHeader = memo(function HostSectionHeader(props: {
  title: string
  icon: Section['icon']
  isProjectGroup: boolean | undefined
  projectGroupDepth: number | undefined
  pendingCreations: Section['pendingCreations']
  collapseKey: string
  collapsed: boolean
  count: number
  pending: boolean
  groupByRepo: boolean
  repoLook: RepoLook | null | undefined
  onToggle: (collapseKey: string) => void
}) {
  const colors = useUiColors()
  const pendingCreations = props.pendingCreations?.map((creation) => (
    <HostPendingCreationRow key={creation.key} creation={creation} />
  ))
  if (!props.title) {
    return pendingCreations ? <>{pendingCreations}</> : null
  }
  // A repo's own icon is the section's only repo colour once its rows hide the repo; a project
  // group (a folder of repos) has none.
  const icon =
    props.icon === 'pin' ? (
      <Pin strokeWidth={ICON_STROKE} size={16} color={colors.mutedForeground} />
    ) : props.groupByRepo && !props.isProjectGroup ? (
      <MobileRepoIcon
        repoIcon={props.repoLook?.icon ?? null}
        size={16}
        color={props.repoLook?.color ?? colors.mutedForeground}
      />
    ) : undefined
  const indent = projectGroupHeaderIndent(props.projectGroupDepth)
  return (
    <>
      {/* Paper's plain section header (footnote muted, 24 above, 8 below), as a fold toggle. */}
      <Pressable
        onPress={() => props.onToggle(props.collapseKey)}
        accessibilityRole="button"
        accessibilityLabel={`${props.title}, ${props.count}`}
        accessibilityState={{ expanded: !props.collapsed }}
        style={indent > 0 ? { paddingLeft: indent } : undefined}
      >
        {({ pressed }) => (
          <MotionSurface
            className="min-h-11 flex-row items-center gap-1.5 px-4 pt-6 pb-2"
            style={pressFillStyle(pressed, colors.fillPressed)}
          >
            {icon}
            <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
              {props.title}
            </Text>
            <Text variant="footnote" tone="muted" className="tabular-nums">
              {props.count}
            </Text>
            <View className="flex-1" />
            {props.pending ? <Spinner /> : null}
            <DisclosureChevron expanded={!props.collapsed} collapsedDeg={-90} expandedDeg={0}>
              <Icon icon={ChevronDownGlyph} size={16} color={colors.mutedForeground} />
            </DisclosureChevron>
          </MotionSurface>
        )}
      </Pressable>
      {pendingCreations}
    </>
  )
})
