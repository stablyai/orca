import { useRef, useState } from 'react'
import { View } from 'react-native'
import { ListRow } from '../components/list/ListGroup'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from '../settings/settings-screen-frame'
import { cloudBotsFailureOf } from './cloud-bots-gateway'
import { failureMessage, failureState } from './cloud-bots-display'
import { retryableRequestIds } from './cloud-bots-request-id'

/**
 * One text box and a Send row, for asking a bot, following up in a run, or answering its question.
 * A retry of the same text reuses its request id, so a send whose answer was lost never posts twice.
 */
export function CloudBotComposer(props: {
  placeholder: string
  sendLabel: string
  onSend: (text: string, requestId: string) => Promise<void>
  testID?: string
}) {
  const t = useMobileTranslation()
  const ids = useRef(retryableRequestIds())
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trimmed = text.trim()
  const send = async () => {
    if (!trimmed || busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await props.onSend(trimmed, ids.current.idFor(trimmed))
      ids.current.settled()
      setText('')
    } catch (failure) {
      setError(failureMessage(failureState(cloudBotsFailureOf(failure)), t))
    } finally {
      setBusy(false)
    }
  }
  return (
    <View testID={props.testID}>
      <TextField
        value={text}
        onChangeText={setText}
        placeholder={props.placeholder}
        multiline
        editable={!busy}
        accessibilityLabel={props.placeholder}
      />
      <ListRow
        title={props.sendLabel}
        onPress={() => void send()}
        disabled={!trimmed}
        busy={busy}
        accessibilityRole="button"
        strong
      />
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
    </View>
  )
}
