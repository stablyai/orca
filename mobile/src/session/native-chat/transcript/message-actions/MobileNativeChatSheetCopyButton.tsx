import { useEffect, useRef, useState } from 'react'
import { Alert } from 'react-native'
import { Check, Copy } from 'lucide-react-native'
import { SheetSecondaryButton } from '../../../../components/sheets/SheetSecondaryButton'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { triggerError, triggerSuccess } from '../../../../platform/haptics/haptics'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'

/** Long enough to read "Copied", short enough that a second copy finds the button ready. */
const COPIED_MS = 1600

/** A sheet's copy button: on a copy it turns to a green check and "Copied" for a moment, with a tap. */
export function MobileNativeChatSheetCopyButton({
  label,
  text
}: {
  label: string
  text: string
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const clipboard = useClipboardWriter()
  const [copied, setCopied] = useState(false)
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (settle.current !== null) {
        clearTimeout(settle.current)
      }
    },
    []
  )
  const copy = () => {
    void clipboard.writeText(text).then(
      () => {
        triggerSuccess()
        setCopied(true)
        if (settle.current !== null) {
          clearTimeout(settle.current)
        }
        settle.current = setTimeout(() => setCopied(false), COPIED_MS)
      },
      (error: unknown) => {
        triggerError()
        Alert.alert(t('chat.toolSheet.copyFailed', 'Copy failed'), errorMessage(error))
      }
    )
  }
  return (
    <SheetSecondaryButton
      icon={copied ? Check : Copy}
      iconColor={copied ? colors.statusGreen : undefined}
      label={copied ? t('common.copied', 'Copied') : label}
      onPress={copy}
    />
  )
}
