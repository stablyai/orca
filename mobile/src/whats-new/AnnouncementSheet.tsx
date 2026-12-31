import { X } from 'lucide-react-native'
import { useMemo, useState } from 'react'
import { Image, Pressable, useWindowDimensions, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { runOnJS } from 'react-native-reanimated'
import { SHEET_FLOAT_GAP } from '../components/bottom-drawer/bottom-drawer-constants'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { useWindowSafeAreaInsets } from '../layout/side-safe-area'
import type { HomeTabId } from '../home/tabs/home-tabs'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import {
  STAGE_HEIGHT,
  STAGE_WIDTH,
  type Announcement,
  type AnnouncementEntry
} from './announcement'
import { ANNOUNCEMENT_CONTENTS } from './announcement-contents'
import { AnnouncementCopy } from './AnnouncementCopy'
import { AnnouncementProgress } from './AnnouncementProgress'
import { useAnnouncementPages } from './use-announcement-pages'

// Under this a scene is too small to read, e.g. on a phone held sideways: only its picture stays.
const MIN_SCENE_HEIGHT = 220
const PICTURE_ONLY_HEIGHT = 96
const WORDS_HEIGHT_GUESS = 230
const TURN_DISTANCE = 40

export function AnnouncementSheet(props: {
  entry: AnnouncementEntry | null
  onClose: () => void
  onOpenTab: (tab: HomeTabId) => void
}) {
  const { entry, onClose, onOpenTab } = props
  // Kept while the sheet slides away.
  const [shown, setShown] = useState(entry)
  if (entry !== null && entry !== shown) {
    setShown(entry)
  }
  const announcement = shown ? ANNOUNCEMENT_CONTENTS[shown.id] : undefined
  return announcement ? (
    <BottomDrawer visible={entry !== null} onClose={onClose} edgeToEdge>
      <AnnouncementBody announcement={announcement} onClose={onClose} onOpenTab={onOpenTab} />
    </BottomDrawer>
  ) : null
}

function AnnouncementBody(props: {
  announcement: Announcement
  onClose: () => void
  onOpenTab: (tab: HomeTabId) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { onClose, onOpenTab } = props
  const { art, Scene, pages, action } = props.announcement
  const { page, moving, turning, onTouched, goTo } = useAnnouncementPages(pages)
  const [wordsHeight, setWordsHeight] = useState(WORDS_HEIGHT_GUESS)
  const hero = useHeroSize(wordsHeight)
  const turn = useMemo(
    () =>
      Gesture.Pan()
        // Just past a row's own swipe, so a scene can offer one; any later and the sheet's scroller takes the touch.
        .activeOffsetX([-12, 12])
        .failOffsetY([-14, 14])
        .onEnd((event) => {
          if (Math.abs(event.translationX) > TURN_DISTANCE) {
            runOnJS(goTo)(page + (event.translationX < 0 ? 1 : -1))
          }
        }),
    [goTo, page]
  )
  return (
    <GestureDetector gesture={turn}>
      <View collapsable={false} onTouchStart={onTouched}>
        <View style={[styles.hero, { height: hero.height }]}>
          <Image source={art} style={styles.art} resizeMode="cover" accessible={false} />
          {hero.scale > 0 ? (
            <View
              style={[
                styles.stage,
                {
                  left: (hero.width - STAGE_WIDTH) / 2,
                  // Not `scale`, which blurs what it shrinks on iOS.
                  transform: [{ scaleX: hero.scale }, { scaleY: hero.scale }]
                }
              ]}
              pointerEvents="box-none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              aria-hidden
            >
              <Scene page={page} moving={moving} onTouched={onTouched} />
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.close', 'Close')}
            hitSlop={8}
            onPress={onClose}
            style={({ pressed }) => [styles.close, pressed && styles.closePressed]}
          >
            <X size={16} color="#ffffff" strokeWidth={2.4} />
          </Pressable>
        </View>
        <View
          style={styles.words}
          onFocus={onTouched}
          onLayout={(event) => setWordsHeight(event.nativeEvent.layout.height)}
        >
          {pages.length > 1 ? (
            <AnnouncementProgress page={page} pages={pages} turning={turning} onSelect={goTo} />
          ) : null}
          <AnnouncementCopy pages={pages} page={page} moving={moving} />
          <View style={styles.action}>
            <SheetPrimaryButton
              label={action.label(t)}
              onPress={() => {
                onClose()
                onOpenTab(action.tab)
              }}
            />
          </View>
        </View>
      </View>
    </GestureDetector>
  )
}

/** The picture takes what the words leave, up to the stage's own shape. */
function useHeroSize(wordsHeight: number): { width: number; height: number; scale: number } {
  const screen = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const { isWideLayout, modalMaxWidth } = useResponsiveLayout()
  const across = screen.width - insets.left - insets.right
  const width = (isWideLayout ? Math.min(across, modalMaxWidth) : across) - SHEET_FLOAT_GAP * 2
  const room = screen.height - insets.top - insets.bottom - spacing.lg * 2 - wordsHeight
  const height = Math.min(room, (STAGE_HEIGHT * Math.min(width, 460)) / STAGE_WIDTH)
  return height < MIN_SCENE_HEIGHT
    ? { width, height: PICTURE_ONLY_HEIGHT, scale: 0 }
    : { width, height, scale: height / STAGE_HEIGHT }
}

const stylesSheet = themedStyleSheet(() => ({
  hero: {
    overflow: 'hidden',
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
    backgroundColor: '#0b1530'
  },
  art: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  stage: {
    position: 'absolute',
    top: 0,
    width: STAGE_WIDTH,
    height: STAGE_HEIGHT,
    transformOrigin: 'top center'
  },
  // On a picture, so it keeps one look in both themes.
  close: {
    position: 'absolute',
    top: 14,
    right: 14,
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(10, 10, 14, 0.5)'
  },
  closePressed: { backgroundColor: 'rgba(10, 10, 14, 0.75)' },
  words: { paddingHorizontal: spacing.xl, paddingTop: spacing.lgx },
  action: { marginTop: spacing.xl }
}))
