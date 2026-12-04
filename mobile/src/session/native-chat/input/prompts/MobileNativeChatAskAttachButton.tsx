import { useState } from 'react'
import { ActivityIndicator, Keyboard, Pressable } from 'react-native'
import { Paperclip } from 'lucide-react-native'
import { ActionSheetModal } from '../../../../components/sheets/ActionSheetModal'
import { COMPOSER_CONTROL_HIT_SLOP } from '../../../../components/composer-input/composer-input-styles'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatAttachActions } from '../../composer/attachments/mobile-native-chat-attach-actions'
import { MobileNativeChatComposerAttachments } from '../../composer/attachments/MobileNativeChatComposerAttachments'
import { AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  useMobileNativeChatAskAttachments,
  type MobileNativeChatAskAttachTo,
  type MobileNativeChatAskFiles
} from './use-mobile-native-chat-ask-attachments'
import type { ReactNode } from 'react'

/** The answer box's paperclip: Photos or Files, as the composer's + offers them. */
export function MobileNativeChatAskAttachButton({
  files,
  disabled: busy
}: {
  files: MobileNativeChatAskFiles
  disabled: boolean
}): React.JSX.Element {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const { uploading } = files
  const disabled =
    busy ||
    files.images.length + files.files.length >= AGENT_SESSION_QUESTION_ANSWER_MAX_ATTACHMENTS
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('chat.ask.attach', 'Attach files')}
        hitSlop={COMPOSER_CONTROL_HIT_SLOP}
        disabled={disabled}
        onPress={() => {
          Keyboard.dismiss()
          setOpen(true)
        }}
        style={({ pressed }) => [
          { padding: 4, opacity: disabled ? 0.4 : 1 },
          pressed && pressedStyle
        ]}
      >
        {uploading ? (
          <ActivityIndicator size="small" color={colors.textSecondary} />
        ) : (
          <Paperclip size={18} color={colors.textSecondary} />
        )}
      </Pressable>
      <ActionSheetModal
        visible={open}
        actions={mobileNativeChatAttachActions({
          onPhotos: files.attachPhotos,
          onFiles: files.attachFiles,
          t
        })}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

/** The files on the question on screen; removable until the answer goes. */
export function MobileNativeChatAskFileStrip({
  files,
  disabled
}: {
  files: MobileNativeChatAskFiles
  disabled: boolean
}): React.JSX.Element {
  return (
    <MobileNativeChatComposerAttachments
      images={files.images}
      files={files.files}
      onRemoveImage={disabled ? undefined : files.removeImage}
      onRemoveFile={disabled ? undefined : files.removeFile}
    />
  )
}

/** What the ask card needs of a question's files: their paths, upload state and its two controls. */
export type MobileNativeChatAskFileControls = MobileNativeChatAskFiles & {
  button: (disabled: boolean) => ReactNode
  strip: (disabled: boolean) => ReactNode
}

/** Kept outside the ask card, so the card draws files without carrying the upload and sheet code. */
export function useMobileNativeChatAskFileControls(
  attachTo: MobileNativeChatAskAttachTo | null,
  question: number,
  questionCount: number
): MobileNativeChatAskFileControls | null {
  const files = useMobileNativeChatAskAttachments(attachTo, question, questionCount)
  return files
    ? {
        ...files,
        button: (disabled) => <MobileNativeChatAskAttachButton files={files} disabled={disabled} />,
        strip: (disabled) => <MobileNativeChatAskFileStrip files={files} disabled={disabled} />
      }
    : null
}
