import { useRef, useState, type RefObject } from 'react'
import { ActivityIndicator, Keyboard, Pressable, type TextInputInstance } from 'react-native'
import {
  AtSign,
  Film,
  Goal,
  Image,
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
import type { MobilePickedFileSource } from '../../../../platform/media-picking/media-picker-contract'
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

/** The composer's + button: the add-to-message sheet, or the photo library when photos are all it can add. */
export function MobileNativeChatComposerAttachButton({
  onAttachImage,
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
  onAttachImage: (() => void) | undefined
  /** Files from the Files app or videos from the photo library, streamed to the host. */
  onAttachFiles: ((from: MobilePickedFileSource) => void) | undefined
  structured: boolean
  isAttaching: boolean
  disabled: boolean
  /** The field the add-to-message sheet gives the focus back to, if that had it. */
  field?: { focused: boolean; ref: RefObject<TextInputInstance | null> }
  /** A structured chat's workspace rows; without them the sheet offers photos, files and videos. */
  menu?: AddSheet
  plan?: MobileNativeChatPlanSwitch
  /** Enters goal mode; absent while it is on or where the chat has none. */
  onGoal?: (() => void) | undefined
  /** The button stands in the side strip; its sheet stays here, open while the button moves. */
  rail?: boolean
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const [attachOpen, setAttachOpen] = useState(false)
  const hadFocus = useRef(false)
  const sheet = structured ? menu : undefined
  // With only photos to add, the + opens the library at once.
  const opensSheet = sheet !== undefined || onAttachFiles !== undefined
  const open = opensSheet ? () => setAttachOpen(true) : onAttachImage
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
        opensSheet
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
      {opensSheet ? (
        <AddToMessageSheet
          visible={attachOpen}
          onClose={() => setAttachOpen(false)}
          onDismissed={() => {
            if (hadFocus.current) {
              field?.ref.current?.focus()
            }
          }}
          sheet={sheet}
          onPhotos={onAttachImage}
          onFiles={onAttachFiles}
          plan={plan}
          onGoal={onGoal}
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
  onFiles,
  plan,
  onGoal
}: {
  visible: boolean
  onClose: () => void
  /** It leaves with nothing picked. */
  onDismissed: () => void
  sheet: AddSheet | undefined
  onPhotos: (() => void) | undefined
  onFiles: ((from: MobilePickedFileSource) => void) | undefined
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
      {onPhotos || onFiles ? (
        <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.group}>
          {onPhotos ? (
            <ListRow
              key="photos"
              title={t('session.nativeChatAttachActions.photos', 'Photos')}
              leading={icon(Image)}
              onPress={closeThen(onPhotos, afterCloseRef)}
            />
          ) : null}
          {onFiles ? (
            <ListRow
              key="files"
              title={t('session.nativeChatAttachActions.files', 'Files')}
              leading={icon(Paperclip)}
              onPress={closeThen(() => onFiles('files'), afterCloseRef)}
            />
          ) : null}
          {onFiles ? (
            <ListRow
              key="videos"
              title={t('session.nativeChatAttachActions.videos', 'Videos')}
              leading={icon(Film)}
              onPress={closeThen(() => onFiles('videos'), afterCloseRef)}
            />
          ) : null}
        </ListGroup>
      ) : null}
      {sheet ? (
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
      ) : null}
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
