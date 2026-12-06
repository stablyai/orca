import { useRef, useState } from 'react'
import { Keyboard } from 'react-native'
import {
  AtSign,
  Goal,
  Image,
  Package,
  Paperclip,
  PencilRuler,
  Plus,
  Terminal
} from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { IconButton } from '../../../../ui/components/IconButton'
import { ListRow } from '../../../../ui/components/ListRow'
import { ListSection } from '../../../../ui/components/ListSection'
import { Sheet } from '../../../../ui/components/Sheet'
import { SheetHeader } from '../../../../ui/components/sheet-header'
import { MobileNativeChatPendingDisc } from '../../input/MobileNativeChatPendingDisc'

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

/** The composer's + button: the add-to-message sheet in a structured chat, else the photo library. */
export function MobileNativeChatComposerAttachButton({
  onAttachImage,
  onAttachFiles,
  structured,
  isAttaching,
  disabled,
  menu,
  plan,
  onGoal
}: {
  onAttachImage: (() => void) | undefined
  onAttachFiles: (() => void) | undefined
  structured: boolean
  isAttaching: boolean
  disabled: boolean
  /** A structured chat's add-to-message sheet; without it the button opens the photo library. */
  menu?: AddSheet
  plan?: MobileNativeChatPlanSwitch
  /** Enters goal mode; absent while it is on or where the chat has none. */
  onGoal?: (() => void) | undefined
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const [attachOpen, setAttachOpen] = useState(false)
  // A terminal-backed chat has only photos to add, so its + opens the library at once.
  const sheet = structured ? menu : undefined
  const open = sheet ? () => setAttachOpen(true) : onAttachImage
  if (!open) {
    return null
  }
  const label = sheet
    ? t('chat.composer.addToMessage', 'Add to message')
    : t('chat.composer.attachImage', 'Attach image')
  const attachPress = () => {
    Keyboard.dismiss()
    open()
  }
  return (
    <>
      {isAttaching ? (
        <MobileNativeChatPendingDisc label={label} variant="tonal" />
      ) : (
        <IconButton
          icon={Plus}
          variant="tonal"
          accessibilityLabel={label}
          onPress={attachPress}
          disabled={disabled}
        />
      )}
      {sheet ? (
        <AddToMessageSheet
          visible={attachOpen}
          onClose={() => setAttachOpen(false)}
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
  sheet,
  onPhotos,
  onFiles,
  plan,
  onGoal
}: {
  visible: boolean
  onClose: () => void
  sheet: AddSheet
  onPhotos: (() => void) | undefined
  onFiles: (() => void) | undefined
  plan: MobileNativeChatPlanSwitch | undefined
  onGoal: (() => void) | undefined
}): React.JSX.Element {
  const t = useMobileTranslation()
  const [planPending, setPlanPending] = useState<boolean | null>(null)
  // Pickers wait for the sheet to go: iOS cannot present them over its Modal.
  const afterCloseRef = useRef<(() => void) | null>(null)
  const closeThen = (action: () => void) => () => {
    afterCloseRef.current = action
    onClose()
  }
  const icon = (glyph: typeof Image) => ({ kind: 'icon' as const, icon: glyph })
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
    <Sheet
      visible={visible}
      onClose={onClose}
      onAfterClose={() => {
        const run = afterCloseRef.current
        afterCloseRef.current = null
        run?.()
      }}
      header={
        <SheetHeader
          kind="picker"
          title={t('chat.composer.addToMessage', 'Add to message')}
          onClose={onClose}
          closeLabel={t('common.close', 'Close')}
        />
      }
    >
      {onPhotos || onFiles ? (
        <ListSection first>
          {onPhotos ? (
            <ListRow
              key="photos"
              title={t('session.nativeChatAttachActions.photos', 'Photos')}
              leading={icon(Image)}
              onPress={closeThen(onPhotos)}
            />
          ) : null}
          {onFiles ? (
            <ListRow
              key="files"
              title={t('session.nativeChatAttachActions.files', 'Files')}
              leading={icon(Paperclip)}
              onPress={closeThen(onFiles)}
            />
          ) : null}
        </ListSection>
      ) : null}
      <ListSection first={!onPhotos && !onFiles}>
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
      </ListSection>
      {plan || onGoal ? (
        <ListSection>
          {plan ? (
            <ListRow
              key="plan"
              title={planLabel}
              leading={icon(PencilRuler)}
              toggle={{
                value: planOn,
                disabled: plan.disabled,
                pending: planPending !== null,
                accessibilityLabel: planLabel,
                onValueChange: setPlan
              }}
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
        </ListSection>
      ) : null}
    </Sheet>
  )
}
