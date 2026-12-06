import { useState } from 'react'
import type { KeyboardTypeOptions } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { TextField } from '../composer-input/TextField'
import { SheetHeader } from '../nav-bar/SheetHeader'

type SheetProps = {
  title: string
  /** What the text is for, e.g. the item being renamed; one line under the title. */
  subtitle?: string
  /** A hint under the field. */
  message?: string
  value: string
  onChangeText: (value: string) => void
  placeholder?: string
  submitLabel?: string
  /** The back-out's label, when "Cancel" would read as the submit itself. */
  cancelLabel?: string
  selectTextOnFocus?: boolean
  /** Part of the text selected when the field opens, e.g. a file's name without its extension; wins over selectTextOnFocus. */
  initialSelection?: { start: number; end: number }
  allowEmpty?: boolean
  keyboardType?: KeyboardTypeOptions
  /** Shown under the field; the text stays so the user can retry. */
  error?: string | null
  /** A save in flight: Save is disabled so it can't be sent twice. */
  busy?: boolean
  /** Why Save is off or still waiting (e.g. the desktop is offline); shown under the field. */
  notice?: { icon: LucideIcon; text: string } | null
  /** Save is off for a reason the notice gives; the text stays editable. */
  submitBlocked?: boolean
  onSubmit: (value: string) => void
  onCancel: () => void
}

type Props = Omit<
  SheetProps,
  'value' | 'onChangeText' | 'error' | 'busy' | 'notice' | 'submitBlocked'
> & {
  visible: boolean
  defaultValue?: string
  /** Called once the drawer has gone, which is when the field stops holding the focus. */
  onAfterClose?: () => void
}

export function TextInputModal({
  visible,
  defaultValue = '',
  onCancel,
  onAfterClose,
  ...sheetProps
}: Props) {
  const [value, setValue] = useState(defaultValue)
  const [previousVisible, setPreviousVisible] = useState(visible)
  const [previousDefaultValue, setPreviousDefaultValue] = useState(defaultValue)

  // Reset before opening commit to prevent previous-value flash; preserve close-animation state.
  const shouldResetValue = visible && (!previousVisible || defaultValue !== previousDefaultValue)
  if (visible !== previousVisible || shouldResetValue) {
    setPreviousVisible(visible)
    if (shouldResetValue) {
      setPreviousDefaultValue(defaultValue)
      setValue(defaultValue)
    }
  }

  return (
    <BottomDrawer visible={visible} onClose={onCancel} onAfterClose={onAfterClose}>
      <TextInputSheetContent
        {...sheetProps}
        value={value}
        onChangeText={setValue}
        onCancel={onCancel}
      />
    </BottomDrawer>
  )
}

/** The text sheet's body, for a drawer that is already open (e.g. a menu that swaps to it). */
export function TextInputSheetContent({
  title,
  subtitle,
  message,
  value,
  onChangeText,
  placeholder,
  submitLabel,
  cancelLabel,
  selectTextOnFocus = false,
  initialSelection,
  allowEmpty = false,
  keyboardType,
  error,
  busy = false,
  notice,
  submitBlocked = false,
  onSubmit,
  onCancel
}: SheetProps) {
  const colors = useUiColors()
  const t = useMobileTranslation()

  // Applied once: the user's first move of the caret or selection takes over.
  const [selection, setSelection] = useState(initialSelection)
  const filled = !submitBlocked && (allowEmpty || value.trim().length > 0)
  const canSubmit = !busy && filled
  const NoticeIcon = notice?.icon

  function handleSubmit() {
    if (canSubmit) {
      onSubmit(value.trim())
    }
  }

  return (
    <>
      <SheetHeader
        title={title}
        {...(subtitle !== undefined ? { subtitle } : {})}
        leading={{ label: cancelLabel ?? t('common.cancel', 'Cancel'), onPress: onCancel }}
        trailing={{
          label: submitLabel ?? t('common.save', 'Save'),
          onPress: handleSubmit,
          disabled: !filled,
          busy
        }}
      />
      {/* Paper's form body: the field 16 under the header. */}
      <View className="pt-4">
        <TextField
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          selectTextOnFocus={selectTextOnFocus && !initialSelection}
          selection={selection}
          onSelectionChange={selection ? () => setSelection(undefined) : undefined}
          keyboardType={keyboardType}
          returnKeyType="done"
          onSubmitEditing={handleSubmit}
          // Paper's form control: fill on the popover sheet, radius md.
          style={{ backgroundColor: colors.fill, borderRadius: 10 }}
        />
      </View>
      {/* Paper TextField's helper or error: footnote, 8 under the control. */}
      {error ? (
        <Text
          variant="footnote"
          tone="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="pt-2"
        >
          {error}
        </Text>
      ) : notice && NoticeIcon ? (
        // A note with the reason's icon: Save is off or waiting until the computer is back.
        <View className="flex-row gap-2 pt-2" accessibilityRole="alert">
          <View className="pt-px">
            <Icon icon={NoticeIcon} size={16} color={colors.mutedForeground} />
          </View>
          <Text variant="footnote" tone="muted" className="min-w-0 flex-1">
            {notice.text}
          </Text>
        </View>
      ) : message ? (
        <Text variant="footnote" tone="muted" className="pt-2">
          {message}
        </Text>
      ) : null}
    </>
  )
}
