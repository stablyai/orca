import { useRef, useState } from 'react'
import { Pressable, View } from 'react-native'
import { X } from 'lucide-react-native'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { commentBodyKeepingBlockIndent } from '#shared/github/comments/comment-body-indent'
import { isSubmittableCommentBody } from './pr-comment-actions'
import { MessageBox } from '../../../../components/composer-input/MessageBox'
import { composerInputStylesSheet } from '../../../../components/composer-input/composer-input-styles'
import { useDurableDraftField } from '../../../../drafts/durable-draft-fields'
import { usePrEditDraft } from '../use-pr-edit-draft'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'

type Props = {
  // Share plain-text composer across root comment, reply and edit.
  placeholder: string
  submitLabel: string
  submitting: boolean
  // The text being edited; the reply/add cases leave it out.
  initialBody?: string
  // Where the text waits until it is posted or saved, through closing and the app being killed.
  draftKey: string | null
  // Resolves to true on success; the composer clears + collapses (caller-driven via key remount or onSubmitted).
  onSubmit: (body: string) => Promise<boolean>
  onCancel?: () => void
  autoFocus?: boolean
  inline?: boolean
}

export function PRCommentComposer({
  placeholder,
  submitLabel,
  submitting,
  initialBody,
  draftKey,
  onSubmit,
  onCancel,
  autoFocus,
  inline
}: Props) {
  const colors = useMobileColors()
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  // A new comment leaves the box as it is sent. Until it is posted the draft keeps it, with what is typed since below.
  const clearsOnSend = initialBody === undefined
  const edit = usePrEditDraft(clearsOnSend ? null : draftKey, initialBody ?? '')
  const [kept, setKept] = useDurableDraftField(clearsOnSend ? draftKey : null, 'body')
  const [body, setBody] = clearsOnSend ? [kept, setKept] : [edit.draft, edit.setDraft]
  const [leftBox, setLeftBox] = useState(false)
  const [typedSince, setTypedSince] = useState('')
  const draftRef = useRef({ sent: '', since: '', whole: '' })
  const typeSince = (since: string) => {
    const { sent } = draftRef.current
    const whole = since ? `${sent}\n\n${since}` : sent
    draftRef.current = { sent, since, whole }
    setTypedSince(since)
    setBody(whole)
  }
  const shown = leftBox ? typedSince : body
  const locked = submitting && !leftBox
  const keepsKeyboard = useKeyboardPersistingTaps('handled')
  // Guard synchronously against double-submit before parent’s async submitting state rerenders.
  const inFlightRef = useRef(false)

  const submit = async () => {
    if (!isSubmittableCommentBody(shown) || submitting || inFlightRef.current) {
      return
    }
    inFlightRef.current = true
    draftRef.current = { sent: body, since: '', whole: body }
    setTypedSince('')
    setLeftBox(clearsOnSend)
    try {
      if (await onSubmit(commentBodyKeepingBlockIndent(body))) {
        const { since, whole } = draftRef.current
        // A reopened composer shares the draft; text typed there since stays.
        setKept((current) => (current === whole ? since : current))
        edit.clearSaved(whole)
      }
    } finally {
      setLeftBox(false)
      inFlightRef.current = false
    }
  }

  return (
    <View ref={keepsKeyboard}>
      <MessageBox
        value={shown}
        onChangeText={leftBox ? typeSince : setBody}
        placeholder={placeholder}
        editable={!locked}
        autoFocus={autoFocus}
        inline={inline}
        onSend={() => void submit()}
        canSend={isSubmittableCommentBody(shown) && !leftBox}
        sending={locked}
        sendAccessibilityLabel={submitLabel}
        leading={
          onCancel ? (
            <Pressable
              style={({ pressed }) => [
                composerInputStyles.ghostButton,
                pressed && composerInputStyles.pressed
              ]}
              onPress={onCancel}
              disabled={submitting}
              accessibilityRole="button"
              accessibilityLabel={t('common.cancel', 'Cancel')}
            >
              <X size={19} color={colors.textSecondary} strokeWidth={2} />
            </Pressable>
          ) : undefined
        }
      />
    </View>
  )
}
