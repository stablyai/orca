import { memo } from 'react'
import { ActivityIndicator, Pressable, View } from 'react-native'
import { Pin } from 'lucide-react-native'
import { SectionHeader } from '../../components/list/ListGroup'
import { MobileRepoIcon } from '../../components/icons/MobileRepoIcon'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { Section } from '../../worktree/workspace-list/workspace-list-types'
import type { RepoLook } from '../catalog/host-repo-looks'
import { HostPendingCreationRow } from './host-pending-creation-row'
import { projectGroupHeaderIndent } from '../../worktree/project-sections/project-group-indent'
import { pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { HostScreenController } from '../use-host-screen-controller'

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
  pinRepo?: Section['repo']
  pinLabel: string
  projectPinned: boolean
  onToggleProjectPin: HostScreenController['settings']['toggleProjectPin']
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { pinRepo } = props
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
      <Pin size={12} color={colors.textMuted} />
    ) : props.groupByRepo && !props.isProjectGroup ? (
      <MobileRepoIcon
        repoIcon={props.repoLook?.icon ?? null}
        size={14}
        color={props.repoLook?.color ?? colors.textSecondary}
      />
    ) : undefined
  const indent = projectGroupHeaderIndent(props.projectGroupDepth)
  return (
    <>
      <View style={indent > 0 ? { paddingLeft: indent } : undefined}>
        <SectionHeader
          title={props.title}
          count={props.count}
          accessibilityLabel={`${props.title}, ${props.count}`}
          icon={icon}
          trailing={
            props.pending ? <ActivityIndicator size="small" color={colors.textMuted} /> : undefined
          }
          action={
            pinRepo ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={props.pinLabel}
                accessibilityState={{ selected: props.projectPinned }}
                onPress={() => void props.onToggleProjectPin(pinRepo)}
                style={({ pressed }) => [styles.pin, pressed && pressedStyle]}
              >
                <Pin
                  size={14}
                  color={props.projectPinned ? colors.textPrimary : colors.textMuted}
                />
              </Pressable>
            ) : undefined
          }
          expanded={!props.collapsed}
          onToggle={() => props.onToggle(props.collapseKey)}
        />
      </View>
      {pendingCreations}
    </>
  )
})

const stylesSheet = themedStyleSheet(() => ({
  pin: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
