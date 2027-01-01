import { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { KeyedBottomDrawer } from '../../components/bottom-drawer/keyed-bottom-drawer'
import { SheetAnnouncement } from '../../components/hook-trust/OrcaHookTrustDrawer'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { isNewest, type WorktreeDeleteFailure } from './use-worktree-delete-failure'

type Props<Failure = WorktreeDeleteFailure> = {
  failure: Failure
  subjectOf: (failure: WorktreeDeleteFailure) => string
  onDismiss: (failure: WorktreeDeleteFailure) => void
  onDeleteAnyway: (failure: WorktreeDeleteFailure) => void
}

/** Why one delete stopped. While it closes it keeps its own words, and each press names its own workspace. */
export function WorkspaceDeleteFailureSheet(props: Props<WorktreeDeleteFailure | null>) {
  return (
    <KeyedBottomDrawer sheet={props.failure} sheetKey={({ id }) => id} onClose={props.onDismiss}>
      {(failure) => <FailureContent {...props} failure={failure} />}
    </KeyedBottomDrawer>
  )
}

function FailureContent({ failure, subjectOf, onDismiss, onDeleteAnyway }: Props) {
  const { item, script } = failure
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [detailsShown, setDetailsShown] = useState(false)
  // Two presses can land before the sheet redraws; only the first deletes.
  const pressed = useRef(false)
  // After a wait another workspace may be at this path, so Delete then needs a new press in the list.
  const [inTime] = useState(() => Date.now() < failure.deleteUntil)
  const canDelete = script !== undefined && inTime && isNewest(failure)
  const name = item.displayName || item.repo
  const title = failure.kept
    ? t('hostScreen.hostScreenOverlays.workspaceKept', 'Kept "{{name}}"', { name })
    : t('hostScreen.hostScreenOverlays.deleteFailed', 'Failed to delete "{{name}}"', { name })
  const message = !script?.outcome
    ? failure.message
    : script.outcome === 'exited'
      ? t('hostScreen.hostScreenOverlays.archiveScriptFailed', 'Its archive script failed.')
      : t(
          'hostScreen.hostScreenOverlays.archiveScriptUnconfirmed',
          "Couldn't confirm its archive script finished."
        )
  const subject = subjectOf(failure)
  const deleteAnyway = () => {
    if (!pressed.current && isNewest(failure)) {
      pressed.current = true
      onDeleteAnyway(failure)
    }
  }
  return (
    <>
      <SheetAnnouncement title={[title, subject, message].filter(Boolean).join('. ')} />
      <ConfirmContent
        title={title}
        message={[subject, message]}
        details={
          !script?.output ? null : detailsShown ? (
            <View style={styles.output}>
              <Text style={styles.outputText}>{script.output}</Text>
            </View>
          ) : (
            <Pressable
              style={({ pressed }) => [styles.showDetails, pressed && pressedStyle]}
              accessibilityRole="button"
              onPress={() => setDetailsShown(true)}
            >
              <Text style={styles.showDetailsText}>
                {t('agentHistory.panel.showDetails', 'Show details')}
              </Text>
            </Pressable>
          )
        }
        confirmLabel={canDelete ? t('common.delete', 'Delete') : t('common.ok', 'OK')}
        cancelLabel={canDelete ? undefined : null}
        destructive={canDelete}
        onConfirm={canDelete ? deleteAnyway : undefined}
        onCancel={() => onDismiss(failure)}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  showDetails: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.lg },
  showDetailsText: { ...type.footnote, color: colors.textPrimary },
  output: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    padding: spacing.md,
    marginTop: spacing.md
  },
  outputText: { fontSize: 13, fontFamily: typography.monoFamily, color: colors.textPrimary }
}))
