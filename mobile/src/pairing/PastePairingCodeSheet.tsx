import { useEffect, useRef, useState } from 'react'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { cleanPastedPairingCode } from '#shared/remote-runtime/pairing/pasted-pairing-code'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { MobileStateButton } from '../components/feedback/MobileStateView'
import { TextInputSheetContent } from '../components/sheets/TextInputModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useClipboardReader } from '../platform/clipboard/clipboard'
import { triggerError } from '../platform/haptics/haptics'
import { isExpiredPairingCode, parsePairingCode } from './pairing'
import { expiredCodeMessage } from './expired-code-message'

type Props = {
  onCode: (code: string, offer: PairingOffer) => void
  onCancel: () => void
}

/** Takes a pairing code by paste; one that can't be read stays in the field with the reason under it. */
export function PastePairingCodeSheet({ visible, ...props }: Props & { visible: boolean }) {
  const [code, setCode] = useState('')
  const [shown, setShown] = useState(visible)
  // A tap beside the field must not drop what was typed; the next opening starts empty.
  if (visible !== shown) {
    setShown(visible)
    if (visible) {
      setCode('')
    }
  }
  return (
    <BottomDrawer visible={visible} dismissible={code.trim() === ''} onClose={props.onCancel}>
      <PastePairingCode {...props} code={code} onChangeCode={setCode} />
    </BottomDrawer>
  )
}

function PastePairingCode({
  onCode,
  onCancel,
  code,
  onChangeCode
}: Props & { code: string; onChangeCode: (text: string) => void }) {
  const t = useMobileTranslation()
  const clipboard = useClipboardReader()
  const [problem, setProblem] = useState<string | null>(null)
  // A clipboard answer that comes after more typing or a close is dropped.
  const edits = useRef(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function refuse(message: string) {
    triggerError()
    setProblem(message)
  }

  async function paste() {
    const edit = ++edits.current
    const text = await clipboard.readText().catch(() => null)
    if (!mounted.current || edit !== edits.current) {
      return
    }
    if (text === null) {
      refuse(t('session.useTerminalPaste.clipboardReadFailed', "Couldn't read the clipboard"))
    } else if (!text.trim()) {
      refuse(t('app.pairScan.nothingToPaste', 'Nothing to paste. Copy the code first.'))
    } else {
      onChangeCode(text.trim())
      setProblem(null)
    }
  }

  function submit(input: string) {
    const cleaned = cleanPastedPairingCode(input)
    const offer = parsePairingCode(cleaned)
    if (offer) {
      onCode(cleaned, offer)
      return
    }
    refuse(
      isExpiredPairingCode(input)
        ? expiredCodeMessage(t)
        : t(
            'app.pairScan.invalidPairingCode',
            'Not a valid pairing code — copy it from your computer and paste again'
          )
    )
  }

  return (
    <TextInputSheetContent
      title={t('app.pairScan.pasteCodeTitle', 'Paste pairing code')}
      message={t(
        'app.pairScan.pasteCodeMessage',
        'Copy the code shown under the QR on your computer.'
      )}
      placeholder={t('app.pairScan.pasteCodePlaceholder', 'orca://pair?code=... or paste the code')}
      submitLabel={t('app.pairConfirm.pairButton', 'Pair')}
      value={code}
      onChangeText={(text) => {
        edits.current++
        onChangeCode(text)
        setProblem(null)
      }}
      trailing={
        code ? null : (
          <MobileStateButton
            inRow
            label={t('components.terminalToolbarSettings.paste', 'Paste')}
            onPress={() => void paste()}
          />
        )
      }
      error={problem}
      onSubmit={submit}
      onCancel={onCancel}
    />
  )
}
