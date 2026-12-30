import { useRef, useState } from 'react'
import type { PairingOffer } from '../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { MobileStateButton } from '../components/feedback/MobileStateView'
import { TextInputSheetContent } from '../components/sheets/TextInputModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useClipboardReader } from '../platform/clipboard/clipboard'
import { triggerError } from '../platform/haptics/haptics'
import { isExpiredPairingCode, parsePastedPairingCode } from './pairing'
import { expiredCodeMessage } from './expired-code-message'

type Props = {
  onCode: (code: string, offer: PairingOffer) => void
  onCancel: () => void
}

/** Takes a pairing code by paste; one that can't be read stays in the field with the reason under it. */
export function PastePairingCodeSheet({ visible, ...props }: Props & { visible: boolean }) {
  return (
    <BottomDrawer visible={visible} onClose={props.onCancel}>
      <PastePairingCode {...props} />
    </BottomDrawer>
  )
}

function PastePairingCode({ onCode, onCancel }: Props) {
  const t = useMobileTranslation()
  const clipboard = useClipboardReader()
  const [code, setCode] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  // A clipboard answer that comes after more typing is dropped.
  const edits = useRef(0)

  function refuse(message: string) {
    triggerError()
    setProblem(message)
  }

  async function paste() {
    const edit = ++edits.current
    const text = await clipboard.readText().catch(() => null)
    if (edit !== edits.current) {
      return
    }
    if (text === null) {
      refuse(t('session.useTerminalPaste.clipboardReadFailed', "Couldn't read the clipboard"))
    } else if (!text.trim()) {
      refuse(t('app.pairScan.nothingToPaste', 'Nothing to paste. Copy the code first.'))
    } else {
      setCode(text.trim())
      setProblem(null)
    }
  }

  function submit(input: string) {
    const offer = parsePastedPairingCode(input)
    if (offer) {
      onCode(input, offer)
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
        setCode(text)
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
