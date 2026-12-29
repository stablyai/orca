import type { ReactNode, RefObject } from 'react'
import {
  Pressable,
  Text,
  View,
  type HostInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronDown, Settings2 } from 'lucide-react-native'
import { COMPOSER_CONTROL_SIZE } from '../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { FIELD_EDGE, FIELD_PADDING, FIELD_TEXT_INSET } from './launcher-styles'
import type { LauncherBoxModel, LauncherMenu, LauncherMenuAnchors } from './LauncherBox'

/** On top of the box: the project, its computer when that isn't obvious, where to start, and the workspace's settings. */
export function LauncherWhereRow({
  model,
  anchors,
  leaving
}: {
  model: LauncherBoxModel
  anchors: LauncherMenuAnchors
  leaving: (open: () => void) => () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { project, place, runTarget, details, menu, onMenuChange } = model
  const locked = model.submit.busy
  const openMenu = (next: LauncherMenu) => leaving(() => onMenuChange(next))
  return (
    <View style={[styles.whereRow, runTarget && styles.whereRowWraps]}>
      {project ? (
        <WhereLabel
          anchorRef={anchors.project}
          accessibilityLabel={t('newWorkspace.launcher.projectLabel', 'Project: {{name}}', {
            name: project.label
          })}
          label={project.label}
          nameStyle={runTarget ? styles.whereProjectWraps : styles.whereProject}
          icon={
            <View
              style={[styles.dot, { backgroundColor: project.badgeColor ?? colors.textMuted }]}
            />
          }
          open={menu === 'project'}
          disabled={locked}
          onPress={openMenu('project')}
        />
      ) : null}
      {runTarget ? (
        <WhereLabel
          accessibilityLabel={t('newWorkspace.launcher.runsOn', 'Runs on {{name}}', {
            name: runTarget.label
          })}
          label={runTarget.label}
          icon={runTarget.icon}
          disabled={locked}
          onPress={runTarget.onPress && leaving(runTarget.onPress)}
        />
      ) : null}
      <View style={styles.whereEnd}>
        {place ? (
          <WhereLabel
            anchorRef={anchors.place}
            accessibilityLabel={t('newWorkspace.launcher.startIn', 'Start in: {{name}}', {
              name: place.label
            })}
            label={place.label}
            icon={place.icon}
            open={menu === 'place'}
            disabled={locked}
            onPress={place.menu ? openMenu('place') : undefined}
          />
        ) : null}
        {details ? (
          <Pressable
            style={({ pressed }) => [styles.detailsButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={
              details.changed
                ? t('newWorkspace.launcher.detailsChanged', 'Workspace settings, changed')
                : t('newWorkspace.launcher.details', 'Workspace settings')
            }
            disabled={locked}
            hitSlop={4}
            onPress={leaving(details.onPress)}
          >
            <Settings2 size={18} color={colors.textSecondary} strokeWidth={2} />
            {details.changed ? <View style={styles.changedDot} /> : null}
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}

function WhereLabel({
  anchorRef,
  label,
  accessibilityLabel,
  icon,
  open = false,
  nameStyle,
  disabled,
  onPress
}: {
  anchorRef?: RefObject<HostInstance | null>
  label: string
  accessibilityLabel: string
  icon: ReactNode
  open?: boolean
  nameStyle?: StyleProp<ViewStyle>
  disabled: boolean
  onPress: (() => void) | undefined
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <Pressable
      ref={anchorRef}
      style={({ pressed }) => [
        styles.whereLabel,
        nameStyle,
        (open || pressed) && styles.whereLabelOpen
      ]}
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={onPress ? { expanded: open } : undefined}
      disabled={!onPress || disabled}
      onPress={onPress}
    >
      <View style={styles.fixed}>{icon}</View>
      <Text style={styles.whereText} numberOfLines={1}>
        {label}
      </Text>
      {onPress ? (
        <View style={styles.fixed}>
          <ChevronDown size={13} color={colors.textMuted} strokeWidth={2.2} />
        </View>
      ) : null}
    </Pressable>
  )
}

const LABEL_PADDING = spacing.sm

const stylesSheet = themedStyleSheet((colors) => ({
  // Quiet words over the field, their first icon in line with the task.
  whereRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginBottom: spacing.xs,
    marginLeft: FIELD_TEXT_INSET - LABEL_PADDING,
    // Centres the settings over Start.
    marginRight: FIELD_EDGE + FIELD_PADDING - (44 - COMPOSER_CONTROL_SIZE) / 2
  },
  // A computer's name makes three labels, too many for one line of a phone.
  whereRowWraps: { flexWrap: 'wrap' },
  // Together, so the options button never wraps alone.
  whereEnd: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs
  },
  whereLabel: {
    flexShrink: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm,
    paddingHorizontal: LABEL_PADDING,
    borderRadius: radii.control
  },
  // A short project name stays whole; a long one still leaves room for the workspace.
  whereProject: { flexShrink: 0, maxWidth: '45%' },
  whereProjectWraps: { flexShrink: 0, maxWidth: '60%' },
  whereLabelOpen: { backgroundColor: colors.translucentFill },
  whereText: {
    ...type.chatRow,
    flexShrink: 1,
    fontWeight: '500',
    color: colors.textPrimary
  },
  // On the page an icon beside a long label shrinks with it.
  fixed: { flexShrink: 0 },
  dot: { width: 10, height: 10, borderRadius: radii.pill },
  detailsButton: {
    marginLeft: 'auto',
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control
  },
  changedDot: {
    position: 'absolute',
    top: 12,
    right: 11,
    width: 7,
    height: 7,
    borderRadius: radii.pill,
    backgroundColor: colors.accentBlue
  },
  pressed: { opacity: feedback.pressedOpacity }
}))
