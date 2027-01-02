import { useRef, useState, type RefObject } from 'react'
import { ActivityIndicator, Keyboard, Pressable, type TextInputInstance } from 'react-native'
import {
  AtSign,
  Camera,
  Goal,
  Image,
  Images,
  Package,
  Paperclip,
  PencilRuler,
  Plus,
  Terminal
} from 'lucide-react-native'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { useRailButtonStyle } from '../../../../components/nav-bar/NavBarButton'
import { NavRailButton } from '../../../../components/nav-bar/NavRailButton'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import { useMediaPicker } from '../../../../platform/media-picking/media-picker'
import type {
  MobileComposerImagePick,
  MobileRecentPhotoPick
} from '../../../../platform/media-picking/media-picker-contract'
import { MobileRecentPhotosSheet } from './MobileRecentPhotosSheet'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet as inputStylesSheet
} from '../../../../components/composer-input/composer-input-styles'

/** Plan mode as the + sheet's switch; absent where the chat has none. */
export type MobileNativeChatPlanSwitch = {
  on: boolean
  disabled: boolean
  set: (on: boolean) => Promise<unknown>
}

type AddSheet = {
  openFileMenu: () => void
  openSlashMenu: (kind: 'skill' | 'command') => void
  skillCount: number
}

// Opens the shell's sheet only when the upload reads it, so the draft destination is held from the press.
function deferredRecentPhotoPick(
  pickRecentPhotos: () => Promise<MobileRecentPhotoPick | null>
): MobileRecentPhotoPick {
  let picking: Promise<MobileRecentPhotoPick | null> | null = null
  return {
    recentPhotos: {
      async *[Symbol.asyncIterator]() {
        const pick = await (picking ??= pickRecentPhotos())
        if (pick) {
          yield* pick.recentPhotos
        }
      }
    },
    release: (kept) => {
      void picking?.then(
        (pick) => pick?.release(kept),
        () => {}
      )
    }
  }
}

type AttachPressProps = {
  label: string
  isAttaching: boolean
  disabled: boolean
  onPress: () => void
}

function AttachPress({ label, isAttaching, disabled, onPress }: AttachPressProps) {
  const inputStyles = useThemedStyles(inputStylesSheet)
  const colors = useMobileColors()
  const inRail = useRailButtonStyle()
  // The tap itself must not take the focus: what had it is read as the button is pressed.
  const keepsFocus = useKeyboardPersistingTaps('always')
  return (
    <Pressable
      ref={keepsFocus}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [inRail ?? inputStyles.controlButton, pressed && inputStyles.pressed]}
      onPress={onPress}
      disabled={isAttaching || disabled}
      hitSlop={COMPOSER_CONTROL_HIT_SLOP}
    >
      {isAttaching ? (
        <ActivityIndicator size="small" color={colors.textSecondary} />
      ) : (
        <Plus size={inRail ? 22 : 19} color={colors.textPrimary} strokeWidth={2} />
      )}
    </Pressable>
  )
}

/** The composer's + button: the add-to-message sheet in a structured chat, else the photo library. */
export function MobileNativeChatComposerAttachButton({
  onAttachImages,
  onAttachFiles,
  structured,
  isAttaching,
  disabled,
  field,
  menu,
  plan,
  onGoal,
  rail = false
}: {
  /** Photos, Camera and recent photos from the sheet; a terminal-backed chat's + opens the library. */
  onAttachImages: ((pick: MobileComposerImagePick) => void) | undefined
  onAttachFiles: (() => void) | undefined
  structured: boolean
  isAttaching: boolean
  disabled: boolean
  /** The field the add-to-message sheet gives the focus back to, if that had it. */
  field?: { focused: boolean; ref: RefObject<TextInputInstance | null> }
  /** A structured chat's add-to-message sheet; without it the button opens the photo library. */
  menu?: AddSheet
  plan?: MobileNativeChatPlanSwitch
  /** Enters goal mode; absent while it is on or where the chat has none. */
  onGoal?: (() => void) | undefined
  /** The button stands in the side strip; its sheet stays here, open while the button moves. */
  rail?: boolean
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const picker = useMediaPicker()
  const [attachOpen, setAttachOpen] = useState(false)
  const [recentOpen, setRecentOpen] = useState(false)
  const hadFocus = useRef(false)
  // A terminal-backed chat has only photos to add, so its + opens the library at once.
  const sheet = structured ? menu : undefined
  const open = sheet
    ? () => setAttachOpen(true)
    : onAttachImages && (() => onAttachImages('library'))
  // The app's own screens show the strip here; the served page asks the shell to show it.
  const library = onAttachImages ? picker.recentPhotos : null
  const pickRecentPhotos = picker.pickRecentPhotos
  const onRecentPhotos = !onAttachImages
    ? undefined
    : library
      ? () => setRecentOpen(true)
      : pickRecentPhotos
        ? // The upload's own error toast explains a refused pick, such as an oversized photo.
          () => onAttachImages(deferredRecentPhotoPick(pickRecentPhotos))
        : undefined
  if (!open) {
    return null
  }
  const attachPress = () => {
    hadFocus.current = field?.focused === true
    Keyboard.dismiss()
    open()
  }
  const button = (
    <AttachPress
      label={
        sheet
          ? t('chat.composer.addToMessage', 'Add to message')
          : t('chat.composer.attachImage', 'Attach image')
      }
      isAttaching={isAttaching}
      disabled={disabled}
      onPress={attachPress}
    />
  )
  return (
    <>
      {rail ? <NavRailButton slot="add">{button}</NavRailButton> : button}
      {sheet ? (
        <AddToMessageSheet
          visible={attachOpen}
          onClose={() => setAttachOpen(false)}
          onDismissed={() => {
            if (hadFocus.current) {
              field?.ref.current?.focus()
            }
          }}
          sheet={sheet}
          onPhotos={onAttachImages && (() => onAttachImages('library'))}
          onCamera={
            onAttachImages && picker.canTakePhoto ? () => onAttachImages('camera') : undefined
          }
          onRecentPhotos={onRecentPhotos}
          onFiles={onAttachFiles}
          plan={plan}
          onGoal={onGoal}
        />
      ) : null}
      {library && onAttachImages ? (
        <MobileRecentPhotosSheet
          visible={recentOpen}
          library={library}
          onClose={() => setRecentOpen(false)}
          onAttach={(ids) => onAttachImages(library.pick(ids))}
        />
      ) : null}
    </>
  )
}

function AddToMessageSheet({
  visible,
  onClose,
  onDismissed,
  sheet,
  onPhotos,
  onCamera,
  onRecentPhotos,
  onFiles,
  plan,
  onGoal
}: {
  visible: boolean
  onClose: () => void
  /** It leaves with nothing picked. */
  onDismissed: () => void
  sheet: AddSheet
  onPhotos: (() => void) | undefined
  onCamera: (() => void) | undefined
  /** Absent where neither the app nor the shell can show recent photos. */
  onRecentPhotos: (() => void) | undefined
  onFiles: (() => void) | undefined
  plan: MobileNativeChatPlanSwitch | undefined
  onGoal: (() => void) | undefined
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [planPending, setPlanPending] = useState<boolean | null>(null)
  // The phone's own pickers wait for the sheet to go: iOS cannot present them over its Modal.
  const afterCloseRef = useRef<(() => void) | null>(null)
  // The rest needs only the focus, which the sheet lets go of as it leaves.
  const onLeaveRef = useRef<(() => void) | null>(null)
  const closeThen =
    (action: () => void, when = onLeaveRef) =>
    () => {
      when.current = action
      onClose()
    }
  const icon = (Icon: typeof Image) => <Icon size={16} color={colors.textSecondary} />
  const planOn = planPending ?? plan?.on === true
  const setPlan = (on: boolean) => {
    if (!plan || planPending !== null) {
      return
    }
    setPlanPending(on)
    void plan.set(on).finally(() => setPlanPending(null))
  }
  const planLabel = t('session.nativeChatAttachActions.plan', 'Plan first')
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onLeave={() => {
        const run = onLeaveRef.current
        onLeaveRef.current = null
        if (run) {
          run()
        } else if (!afterCloseRef.current) {
          onDismissed()
        }
      }}
      onAfterClose={() => {
        // A row tapped on the way out, too late for the other, still does what it says.
        const picker = afterCloseRef.current
        const run = picker ?? onLeaveRef.current
        afterCloseRef.current = null
        onLeaveRef.current = null
        if (picker) {
          Keyboard.dismiss()
        }
        run?.()
      }}
      dragContentToDismiss
    >
      <SheetHeader title={t('chat.composer.addToMessage', 'Add to message')} />
      {onPhotos || onCamera || onRecentPhotos || onFiles ? (
        <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
          {onPhotos ? (
            <ListRow
              key="photos"
              title={t('session.nativeChatAttachActions.photos', 'Photos')}
              leading={icon(Image)}
              onPress={closeThen(onPhotos, afterCloseRef)}
            />
          ) : null}
          {onCamera ? (
            <ListRow
              key="camera"
              title={t('session.nativeChatAttachActions.takePhoto', 'Take a photo')}
              leading={icon(Camera)}
              onPress={closeThen(onCamera, afterCloseRef)}
            />
          ) : null}
          {onRecentPhotos ? (
            <ListRow
              key="recentPhotos"
              title={t('session.nativeChatAddContext.recentPhotos', 'Recent photos')}
              leading={icon(Images)}
              navigates
              onPress={closeThen(onRecentPhotos, afterCloseRef)}
            />
          ) : null}
          {onFiles ? (
            <ListRow
              key="files"
              title={t('session.nativeChatAttachActions.files', 'Files')}
              leading={icon(Paperclip)}
              onPress={closeThen(onFiles, afterCloseRef)}
            />
          ) : null}
        </ListGroup>
      ) : null}
      <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
        <ListRow
          key="workspaceFile"
          title={t('session.nativeChatAttachActions.workspaceFile', 'Workspace file')}
          leading={icon(AtSign)}
          onPress={closeThen(sheet.openFileMenu)}
        />
        <ListRow
          key="skills"
          title={t('session.nativeChatAttachActions.skills', 'Skills')}
          leading={icon(Package)}
          {...(sheet.skillCount > 0 ? { value: String(sheet.skillCount) } : {})}
          onPress={closeThen(() => sheet.openSlashMenu('skill'))}
        />
        <ListRow
          key="commands"
          title={t('session.nativeChatAttachActions.commands', 'Commands')}
          leading={icon(Terminal)}
          onPress={closeThen(() => sheet.openSlashMenu('command'))}
        />
      </ListGroup>
      {plan || onGoal ? (
        <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
          {plan ? (
            <ListRow
              key="plan"
              title={planLabel}
              leading={icon(PencilRuler)}
              accessory={
                <MobileSwitch
                  value={planOn}
                  disabled={plan.disabled || planPending !== null}
                  accessibilityLabel={planLabel}
                  onValueChange={setPlan}
                />
              }
            />
          ) : null}
          {onGoal ? (
            <ListRow
              key="goal"
              title={t('session.nativeChatAttachActions.goal', 'Set a goal')}
              leading={icon(Goal)}
              onPress={closeThen(onGoal)}
            />
          ) : null}
        </ListGroup>
      ) : null}
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  group: { marginTop: spacing.lg }
}))
