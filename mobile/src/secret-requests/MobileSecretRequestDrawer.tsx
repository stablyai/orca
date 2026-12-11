import { useState } from 'react'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { useNativeDrawerModalCount } from '../components/bottom-drawer/native-drawer-modal-presence'
import { groupFieldStylesSheet } from '../components/composer-input/composer-input-styles'
import { TextField } from '../components/composer-input/TextField'
import { ListGroup } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { SettingsNote } from '../settings/settings-screen-frame'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { useHostClient } from '../transport/connection/host-client-hooks'
import type { SecretRequestCard } from '../../../src/shared/secret-requests/secret-request-contract'
import { useMobileSecretRequests, type MobileSecretResponse } from './use-mobile-secret-requests'

/** The oldest open request on this host; one put aside stays hidden until it ends. */
export function MobileSecretRequestLayer({ hostId }: { hostId: string | undefined }) {
  const { client, state } = useHostClient(hostId)
  const { open, respond } = useMobileSecretRequests(client, state)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const [admitted, setAdmitted] = useState<string | null>(null)
  const drawersUp = useNativeDrawerModalCount()
  const next = open.find((entry) => !hidden.has(entry.id)) ?? null
  // iOS can't present over another drawer's Modal: a new card waits until none is up; a shown one stays.
  if (next && drawersUp === 0 && admitted !== next.id) {
    setAdmitted(next.id)
  } else if (admitted !== null && next?.id !== admitted) {
    // Its drawer unmounted, so a later return must wait like a new card.
    setAdmitted(null)
  }
  const card = next && (drawersUp === 0 || admitted === next.id) ? next : null
  return (
    <MobileSecretRequestDrawer
      key={card?.id ?? 'none'}
      card={card}
      onRespond={respond}
      onHide={(id) => setHidden((current) => new Set(current).add(id))}
    />
  )
}

function MobileSecretRequestDrawer({
  card,
  onRespond,
  onHide
}: {
  card: SecretRequestCard | null
  onRespond: (card: SecretRequestCard, response: MobileSecretResponse) => Promise<void>
  onHide: (id: string) => void
}) {
  const t = useMobileTranslation()
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const answer = (response: MobileSecretResponse): void => {
    if (!card || busy) {
      return
    }
    setBusy(true)
    setError('')
    onRespond(card, response).then(
      () => setValue(''),
      (failure: unknown) => {
        setBusy(false)
        setError(failure instanceof Error ? failure.message : String(failure))
      }
    )
  }

  const kept = !card
    ? ''
    : card.scope === 'once'
      ? t('secretRequests.once', 'Used for this request only, then forgotten.')
      : card.scope === 'bot'
        ? t(
            'secretRequests.keptForBot',
            "Kept sealed on the host as a secret of {{keptIn}}'s project, granted to {{keptIn}}. The project's terminals and agents get it too.",
            { keptIn: card.keptIn ?? '' }
          )
        : t(
            'secretRequests.keptForProject',
            "Kept sealed on the host as a secret of {{keptIn}}, given to the project's terminals and agents.",
            { keptIn: card.keptIn ?? '' }
          )

  return (
    <BottomDrawer
      visible={card !== null}
      dismissible={!busy}
      onClose={() => {
        if (card && !busy) {
          setValue('')
          onHide(card.id)
        }
      }}
    >
      <SheetHeader
        title={card?.name ?? ''}
        subtitle={t('secretRequests.subtitle', 'An agent asks for a secret')}
        leading={{
          label: t('secretRequests.decline', 'Decline'),
          onPress: () => {
            setValue('')
            answer({ decision: 'decline' })
          },
          disabled: busy
        }}
        trailing={{
          label: t('secretRequests.provide', 'Provide'),
          onPress: () => answer({ decision: 'provide', value }),
          disabled: value.length === 0,
          busy
        }}
      />
      <SettingsNote>{card?.why ?? ''}</SettingsNote>
      <ListGroup style={groupFieldStyles.underHeader}>
        <TextField
          value={value}
          onChangeText={(next) => {
            setValue(next)
            setError('')
          }}
          placeholder={card?.name ?? ''}
          accessibilityLabel={t('secretRequests.valueLabel', 'Value for {{name}}', {
            name: card?.name ?? ''
          })}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          textContentType="none"
          importantForAutofill="no"
          returnKeyType="done"
          editable={!busy}
          onSubmitEditing={() => value && answer({ decision: 'provide', value })}
          style={groupFieldStyles.line}
        />
      </ListGroup>
      {error ? <SettingsNote error>{error}</SettingsNote> : <SettingsNote>{kept}</SettingsNote>}
      <SettingsNote>
        {t(
          'secretRequests.privacy',
          "The value stays out of the agent's chat and is masked in its command output, but the agent can still use it."
        )}
      </SettingsNote>
    </BottomDrawer>
  )
}
