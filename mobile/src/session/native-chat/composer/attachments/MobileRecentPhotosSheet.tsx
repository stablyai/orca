import { useState } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerFollowUp } from '../../../../components/bottom-drawer/use-bottom-drawer-follow-up'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../../components/sheets/SheetPrimaryButton'
import type { RecentPhotoLibrary } from '../../../../platform/media-picking/media-picker-contract'
import { BRIDGE_MEDIA_MAX_LIVE_HANDLES } from '../../../../mobile-web-shell/bridge/native-capabilities/bridge-media-verbs'
import { MobileRecentPhotoStrip } from './MobileRecentPhotoStrip'
import { useMobileRecentPhotos } from './use-mobile-recent-photos'

const NO_SELECTION: ReadonlySet<string> = new Set()

/** The newest photos as tiles; tap some, then Attach. Opened from Add to message's Recent photos row. */
export function MobileRecentPhotosSheet({
  visible,
  library,
  onClose,
  onAttach,
  onAfterClose
}: {
  visible: boolean
  /** In-process only: the app's own screens and the shell's sheet, never the served page. */
  library: RecentPhotoLibrary
  onClose: () => void
  onAttach: (ids: readonly string[]) => void
  /** Runs after the sheet slid away and any chosen action ran. */
  onAfterClose?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const recent = useMobileRecentPhotos(library, visible)
  const [selected, setSelected] = useState(NO_SELECTION)
  const { closeThen, drawerProps } = useBottomDrawerFollowUp(onClose)
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current)
      if (!next.delete(id)) {
        next.add(id)
      }
      return next
    })
  return (
    <BottomDrawer
      visible={visible}
      onClose={drawerProps.onClose}
      onAfterClose={() => {
        setSelected(NO_SELECTION)
        drawerProps.onAfterClose()
        onAfterClose?.()
      }}
      dragContentToDismiss
    >
      <SheetHeader
        title={t('session.nativeChatAddContext.recentPhotos', 'Recent photos')}
        onClose={onClose}
      />
      <MobileRecentPhotoStrip
        library={library}
        access={recent.access}
        ids={recent.ids}
        selected={selected}
        selectionFull={selected.size >= BRIDGE_MEDIA_MAX_LIVE_HANDLES}
        onTogglePhoto={toggle}
        onManage={() => closeThen(() => void library.manage())}
      />
      {recent.access === 'denied' ? (
        <Text style={styles.note}>
          {t('session.useImageAttachment.permissionDenied', 'Photo permission denied')}
        </Text>
      ) : null}
      {selected.size > 0 ? (
        <View style={styles.attach}>
          <SheetPrimaryButton
            label={t('session.nativeChatAddContext.attachSelected', 'Attach ({{count}})', {
              count: selected.size
            })}
            onPress={() => {
              const ids = [...selected]
              closeThen(() => onAttach(ids))
            }}
          />
        </View>
      ) : null}
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  attach: {
    paddingBottom: spacing.md
  },
  note: {
    color: colors.textSecondary,
    fontSize: typography.bodySize,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md
  }
}))
