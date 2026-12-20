import { useEffect, useRef, useState } from 'react'
import {
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputInstance
} from 'react-native'
import { ChevronDown, ChevronUp, Quote } from 'lucide-react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  clearMobileNativeChatSelection,
  type MobileNativeChatDraftAnnotation
} from './mobile-native-chat-annotations'

export type MobileNativeChatAnnotationEditorTarget =
  | {
      readonly mode: 'create'
      readonly quote: string
      readonly replyId?: string
      readonly nonce: number
    }
  | {
      readonly mode: 'edit'
      readonly annotation: MobileNativeChatDraftAnnotation
    }

export function MobileNativeChatAnnotationEditorSheet({
  target,
  zIndex,
  stripEdit,
  onSave,
  onClose
}: {
  target: MobileNativeChatAnnotationEditorTarget | null
  zIndex?: number
  stripEdit?: (before: string, after: string) => string
  onSave: (comment: string) => void
  onClose: () => void
}): React.JSX.Element {
  const editorKey =
    target === null
      ? 'closed'
      : target.mode === 'edit'
        ? `edit:${target.annotation.id}:${target.annotation.updatedAt}`
        : `create:${target.nonce}`

  return (
    <BottomDrawer
      visible={target !== null}
      zIndex={zIndex}
      onClose={() => {
        Keyboard.dismiss()
        onClose()
      }}
    >
      {target ? (
        <AnnotationEditorBody
          key={editorKey}
          target={target}
          stripEdit={stripEdit}
          onSave={onSave}
          onClose={onClose}
        />
      ) : null}
    </BottomDrawer>
  )
}

function AnnotationEditorBody({
  target,
  stripEdit,
  onSave,
  onClose
}: {
  target: MobileNativeChatAnnotationEditorTarget
  stripEdit?: (before: string, after: string) => string
  onSave: (comment: string) => void
  onClose: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const quote = target.mode === 'edit' ? target.annotation.quote : target.quote
  const [comment, setComment] = useState(target.mode === 'edit' ? target.annotation.comment : '')
  const [quoteExpanded, setQuoteExpanded] = useState(false)
  const commentInputRef = useRef<TextInputInstance>(null)

  useEffect(() => {
    commentInputRef.current?.focus()
    // Re-assert focus on the next frame so a sibling sheet closing in the same commit cannot steal focus on iOS.
    if (typeof requestAnimationFrame !== 'function') {
      return
    }
    const frame = requestAnimationFrame(() => {
      commentInputRef.current?.focus()
    })
    return () => {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frame)
      }
    }
  }, [])

  const trimmed = comment.trim()
  const canSave = trimmed.length > 0

  const handleCancel = (): void => {
    Keyboard.dismiss()
    onClose()
  }

  const handleSave = (): void => {
    if (!canSave) {
      return
    }
    onSave(trimmed)
    clearMobileNativeChatSelection()
    Keyboard.dismiss()
    onClose()
  }

  const title =
    target.mode === 'edit'
      ? t('chat.annotations.editor.editTitle', 'Edit annotation')
      : t('chat.annotations.editor.addTitle', 'Add annotation')

  const quoteActionLabel = quoteExpanded
    ? t('chat.annotations.editor.collapseQuote', 'Collapse quoted text')
    : t('chat.annotations.editor.expandQuote', 'Expand quoted text')

  return (
    <View testID="annotation-editor-sheet">
      <SheetHeader
        title={title}
        leading={{ label: t('common.cancel', 'Cancel'), onPress: handleCancel }}
        trailing={{
          label: t('common.save', 'Save'),
          onPress: handleSave,
          disabled: !canSave
        }}
      />
      <View style={styles.body}>
        <Pressable
          testID="annotation-editor-quote"
          accessibilityRole="button"
          accessibilityLabel={quoteActionLabel}
          accessibilityState={{ expanded: quoteExpanded }}
          onPress={() => setQuoteExpanded((expanded) => !expanded)}
          style={({ pressed }) => [styles.quoteCard, pressed && pressedStyle]}
        >
          <View style={styles.quoteAccent} />
          <View style={styles.quoteContent}>
            <View style={styles.quoteHeader}>
              <Quote size={12} color={colors.textMuted} strokeWidth={2} />
              <Text style={styles.quoteLabel}>
                {t('chat.annotations.editor.quotedPassage', 'Quoted passage')}
              </Text>
              {quoteExpanded ? (
                <ChevronUp size={14} color={colors.textMuted} strokeWidth={2} />
              ) : (
                <ChevronDown size={14} color={colors.textMuted} strokeWidth={2} />
              )}
            </View>
            <Text style={styles.quoteText} numberOfLines={quoteExpanded ? undefined : 2}>
              {quote}
            </Text>
          </View>
        </Pressable>
        <TextInput
          ref={commentInputRef}
          testID="annotation-editor-input"
          value={comment}
          onChangeText={(next) => setComment(stripEdit ? stripEdit(comment, next) : next)}
          placeholder={t('chat.annotations.editor.placeholder', 'Add your comment…')}
          placeholderTextColor={colors.textMuted}
          selectionColor={colors.accentBlue}
          accessibilityLabel={t('chat.annotations.editor.inputLabel', 'Annotation comment')}
          multiline
          autoFocus
          textAlignVertical="top"
          style={styles.input}
          onKeyPress={(event) => {
            const { nativeEvent } = event
            const modified =
              ('metaKey' in nativeEvent && nativeEvent.metaKey === true) ||
              ('ctrlKey' in nativeEvent && nativeEvent.ctrlKey === true)
            if (
              nativeEvent.key === 'Enter' &&
              modified &&
              !('isComposing' in nativeEvent && nativeEvent.isComposing)
            ) {
              event.preventDefault?.()
              handleSave()
            }
          }}
        />
      </View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  body: {
    paddingBottom: spacing.lg,
    gap: spacing.md
  },
  quoteCard: {
    flexDirection: 'row',
    gap: spacing.sm,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    padding: spacing.md
  },
  quoteAccent: {
    width: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.inputBorder
  },
  quoteContent: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs
  },
  quoteHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  quoteLabel: {
    flex: 1,
    ...type.meta,
    color: colors.textMuted
  },
  quoteText: {
    ...type.rowSubtitle,
    color: colors.textSecondary
  },
  input: {
    ...type.field,
    color: colors.textPrimary,
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.inputBorder,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    minHeight: 100,
    maxHeight: 180
  }
}))
