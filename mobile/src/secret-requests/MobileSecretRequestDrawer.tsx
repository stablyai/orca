import { useMemo, useState } from 'react'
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
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { useReachableServerClients } from '../worktree/execution-hosts/use-reachable-server-clients'
import {
  SECRET_VERIFY_TRIES,
  type SecretRequestCard
} from '../../../src/shared/secret-requests/secret-request-contract'
import { useMobileSecretRequests, type MobileSecretResponse } from './use-mobile-secret-requests'
import { errorMessage } from '../../../src/shared/errors/error-message'

/** The oldest open request on this host or its servers; one put aside stays hidden until it ends. */
export function MobileSecretRequestLayer({ hostId }: { hostId: string | undefined }) {
  const { client, state } = useHostClient(hostId)
  const { hostCapabilities } = useHostProtocolGates()
  const { serverClients } = useReachableServerClients(client, hostCapabilities)
  const clients = useMemo(
    () => new Map(client ? [['paired', client], ...serverClients] : []),
    [client, serverClients]
  )
  const { open, respond } = useMobileSecretRequests(clients, state)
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
        setError(errorMessage(failure))
      }
    )
  }

  const verifyTriesLeft = card?.verify?.triesLeft
  const kept = !card
    ? ''
    : card.setsVerifyValue
      ? t(
          'secretRequests.setsVerifyValue',
          'Sealed on the host for agents to check your answers against later. They never receive it.'
        )
      : verifyTriesLeft !== undefined
        ? t(
            'secretRequests.verify',
            'Only checked against the value set on the host and never handed to the agent; it learns only whether it matched. Nothing is saved; a match stays in memory until Orca restarts, only to mask it in output.'
          )
        : card.scope === 'once'
          ? t(
              'secretRequests.once',
              'Used for this request only, not kept as a project secret. Orca on the host holds it in memory until it restarts, only to mask it in output.'
            )
          : t(
              'secretRequests.keptForProject',
              "Kept sealed on the host as a secret of {{keptIn}}, replacing any {{name}} there. The project's terminals and agents get it; bot turns don't.",
              { keptIn: card.keptIn ?? '', name: card.name }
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
        subtitle={
          verifyTriesLeft !== undefined
            ? t('secretRequests.verifySubtitle', 'An agent asks you to confirm a secret')
            : card?.setsVerifyValue
              ? t('secretRequests.setSubtitle', 'Set a secret to check later')
              : t('secretRequests.subtitle', 'An agent asks for a secret')
        }
        leading={{
          label: t('secretRequests.decline', 'Decline'),
          onPress: () => {
            setValue('')
            answer({ decision: 'decline' })
          },
          disabled: busy
        }}
        trailing={{
          label:
            verifyTriesLeft !== undefined
              ? t('secretRequests.check', 'Check')
              : t('secretRequests.provide', 'Provide'),
          onPress: () => answer({ decision: 'provide', value }),
          disabled: value.length === 0,
          busy
        }}
      />
      {card?.askedFrom ? (
        <SettingsNote>
          {t('secretRequests.from', 'From {{askedFrom}}', { askedFrom: card.askedFrom })}
        </SettingsNote>
      ) : null}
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
      {error ? (
        <SettingsNote error>{error}</SettingsNote>
      ) : verifyTriesLeft !== undefined && verifyTriesLeft < SECRET_VERIFY_TRIES ? (
        <SettingsNote error>
          {t(
            'secretRequests.tryAgain',
            "That didn't match. Try again ({{left}} of {{total}} left).",
            {
              left: verifyTriesLeft,
              total: SECRET_VERIFY_TRIES
            }
          )}
        </SettingsNote>
      ) : null}
      <SettingsNote>{kept}</SettingsNote>
      {verifyTriesLeft === undefined && !card?.setsVerifyValue ? (
        <SettingsNote>
          {t(
            'secretRequests.privacy',
            "The value stays out of the agent's chat and is masked in its command output, but the agent can still use it."
          )}
        </SettingsNote>
      ) : null}
    </BottomDrawer>
  )
}
