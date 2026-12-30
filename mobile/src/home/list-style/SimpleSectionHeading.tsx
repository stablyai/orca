import type { ReactNode } from 'react'
import { ChevronDown, ChevronUp, FolderTree } from 'lucide-react-native'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { MobileRepoIcon } from '../../components/icons/MobileRepoIcon'
import { SectionHeader } from '../../components/list/ListGroup'
import { HostPendingCreationRow } from '../../host-screen/workspace-list/host-pending-creation-row'
import { projectGroupHeaderIndent } from '../../worktree/project-sections/project-group-indent'
import type { Section } from '../../worktree/workspace-list/workspace-list-types'
import { LIST_LEADING_SLOT } from '../../components/list/ListRow'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** A project's heading: its name large enough to find, and a chevron at the end that folds it. */
export function SimpleSectionHeading(props: {
  title: string
  icon?: ReactNode
  collapsed: boolean
  first?: boolean
  indent?: number
  /** A fold the desktop hasn't answered yet spins in place of nothing. */
  pending?: boolean
  onToggle?: () => void
}) {
  const colors = useMobileColors()
  return (
    <View style={props.indent ? { paddingLeft: props.indent } : undefined}>
      <SectionHeader
        title={props.title}
        icon={props.icon}
        variant="prominent"
        first={props.first}
        trailing={
          props.pending ? <ActivityIndicator size="small" color={colors.textMuted} /> : undefined
        }
        expanded={props.onToggle ? !props.collapsed : undefined}
        onToggle={props.onToggle}
      />
    </View>
  )
}

/** The row that ends a project with older workspaces folded away, drawn on the rows' own lanes. */
export function SimpleMoreRow(props: { label: string; open: boolean; onPress: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const Chevron = props.open ? ChevronUp : ChevronDown
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.open }}
      onPress={props.onPress}
      style={({ pressed }) => [styles.more, pressed && styles.pressed]}
    >
      <View style={styles.lane}>
        <Chevron size={16} color={colors.textMuted} />
      </View>
      <Text style={styles.moreText}>{props.label}</Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  more: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
    paddingHorizontal: spacing.lg
  },
  pressed: { backgroundColor: colors.translucentFill },
  lane: { width: LIST_LEADING_SLOT, alignItems: 'center', justifyContent: 'center' },
  // An emoji draws wider than its font size; the slot keeps group titles aligned.
  groupIcon: { width: 20, alignItems: 'center', justifyContent: 'center' },
  moreText: { ...type.rowSubtitle, color: colors.textSecondary }
}))

/** A section's Simple heading and any workspaces still being created under it. */
export function SimpleSectionBlock(props: {
  section: Section
  first: boolean
  collapsed: boolean
  pending?: boolean
  onToggle?: () => void
}) {
  const { section } = props
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      {section.title ? (
        <SimpleSectionHeading
          title={projectName(section)}
          icon={
            section.isProjectGroup ? (
              <View style={styles.groupIcon}>
                <MobileRepoIcon
                  repoIcon={section.projectGroupIcon}
                  size={16}
                  fallback={FolderTree}
                />
              </View>
            ) : undefined
          }
          first={props.first}
          collapsed={props.collapsed}
          pending={props.pending}
          indent={projectGroupHeaderIndent(section.projectGroupDepth)}
          onToggle={props.onToggle}
        />
      ) : null}
      {section.pendingCreations?.map((creation) => (
        <HostPendingCreationRow key={creation.key} creation={creation} />
      ))}
    </>
  )
}

// The desktop tells same-named projects apart by path ("kelvin/Developer/opensource/orca"); the phone shows the name.
function projectName(section: Section): string {
  const name = section.repo?.displayName
  return name && section.title.endsWith(`/${name}`) ? name : section.title
}
