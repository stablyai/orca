import { useShellDialog } from '../../platform/page-dialogs/use-shell-dialog'
import { DrawnTextInputModal } from './DrawnTextInputModal'
import { TextInputSheetContent, type TextInputModalProps } from './TextInputSheetContent'

export { TextInputSheetContent }
export type { TextInputModalProps }

export function TextInputModal(props: TextInputModalProps) {
  const { visible, defaultValue = '', onCancel, onAfterClose, ...sheetProps } = props
  // A part-selection or a subtitle is something the shell's prompt can't hold, so those stay drawn.
  const native = useShellDialog({
    visible,
    request:
      sheetProps.initialSelection || sheetProps.subtitle
        ? null
        : {
            action: 'prompt',
            title: sheetProps.title,
            message: sheetProps.message,
            defaultValue,
            placeholder: sheetProps.placeholder,
            submitLabel: sheetProps.submitLabel,
            cancelLabel: sheetProps.cancelLabel,
            selectTextOnFocus: sheetProps.selectTextOnFocus === true,
            allowEmpty: sheetProps.allowEmpty === true,
            keyboardType: sheetProps.keyboardType
          },
    onAnswer: ({ outcome, value }) => {
      if (outcome === 'confirm' && value !== null) {
        sheetProps.onSubmit(value)
      } else {
        onCancel()
      }
      onAfterClose?.()
    },
    onWithdrawn: onAfterClose
  })
  if (native) {
    return null
  }
  return <DrawnTextInputModal {...props} />
}
