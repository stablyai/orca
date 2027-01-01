import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Alert, Text, View } from 'react-native'
import { ScanFace } from 'lucide-react-native'
import { phoneSshPin } from '#shared/rpc-contract/ssh/phone-ssh'
import { phoneSigner } from '../../modules/orca-phone-ssh/src'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ReadFirst } from '../components/bottom-drawer/ReadFirst'
import { TextField } from '../components/composer-input/TextField'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../components/sheets/SheetSecondaryButton'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileCopyFeedback } from '../platform/clipboard/use-mobile-copy-feedback'
import { SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { PhoneSshSession, type PhoneLoginState } from './phone-ssh-session'

type Props = {
  client: RpcClient | null
  desktopKey: string
  desktopName: string
}

export function PhoneSshSection(props: Props) {
  const { client } = props
  const subscribe = useCallback(
    (notify: () => void) => {
      const offState = client?.onStateChange(notify)
      const offPath = client?.onConnectionPathChange?.(notify)
      return () => {
        offState?.()
        offPath?.()
      }
    },
    [client]
  )
  const transcript = useSyncExternalStore(subscribe, () =>
    client?.getState() === 'connected' ? client.getTranscriptHashB64?.() : null
  )
  // A new physical connection must discard the previous drawer, even with the same device ID.
  return phoneSigner ? (
    <PhoneSshDrawer key={transcript} {...props} connected={!!transcript} />
  ) : null
}

function PhoneSshDrawer({
  client,
  desktopKey,
  desktopName,
  connected
}: Props & { connected: boolean }) {
  const t = useMobileTranslation()
  const [session, setSession] = useState<PhoneSshSession | null>(null)
  const phoneId = connected ? client?.getAuthenticatedDeviceKeyId?.() : null
  const title = t('phoneSsh.title', 'SSH logins')
  useEffect(() => () => session?.close(), [session])
  function close() {
    session?.close()
    setSession(null)
  }
  return (
    <>
      <SettingsSection>
        <ListRow
          title={title}
          navigates
          disabled={!phoneId}
          subtitle={
            phoneId ? undefined : t('phoneSsh.connect', 'Connect with a device key to use Face ID.')
          }
          onPress={() => {
            if (phoneSigner && phoneId && client) {
              setSession(new PhoneSshSession(client, desktopKey, phoneId, phoneSigner))
            }
          }}
        />
      </SettingsSection>
      <BottomDrawer visible={!!session && session.phoneId === phoneId} onClose={close}>
        <SheetHeader
          title={title}
          subtitle={desktopName}
          trailing={{
            label: t('common.done', 'Done'),
            symbol: 'check',
            onPress: close
          }}
        />
        {session && <PhoneSshPanel session={session} />}
      </BottomDrawer>
    </>
  )
}

function PhoneSshPanel({ session }: { session: PhoneSshSession }) {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const styles = useThemedStyles(sheet)
  const [destination, setDestination] = useState('')
  const [hostKey, setHostKey] = useState('')
  const [state, setState] = useState<PhoneLoginState | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [error, setError] = useState(false)
  const identity = state?.identity
  const login = state?.login
  const expiryKey = login && `${login.id}:${login.phase}`
  const expiresAt = login?.expiresAt
  const refreshed = useRef<string | null>(null)
  const approved = login?.phase === 'approved'
  const matches = identity && login && identity.destination === login.destination
  const decisions = {
    approved: t('phoneSsh.approved', 'Approved'),
    denied: t('phoneSsh.denied', 'Denied'),
    cancelled: t('phoneSsh.cancelled', 'Cancelled'),
    ended: t('phoneSsh.ended', 'End requested')
  }

  async function run(action: () => Promise<PhoneLoginState>) {
    if (lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    setError(false)
    try {
      setState(await action())
    } catch {
      setError(true)
      setState(null)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    void run(() => session.read())
  }, [session])
  useEffect(() => {
    if (busy || !expiryKey || !expiresAt || refreshed.current === expiryKey) {
      return
    }
    const timer = setTimeout(
      () => {
        refreshed.current = expiryKey
        void run(() => session.read())
      },
      Math.max(0, expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [busy, expiryKey, expiresAt, session])

  return (
    <View style={styles.stack}>
      {error && (
        <SettingsNote error>
          {t(
            'phoneSsh.failed',
            'Couldn’t confirm the login status. Check the connection, pinned key and Face ID, then check again.'
          )}
        </SettingsNote>
      )}
      {login ? (
        <>
          <View style={styles.card}>
            <Text style={styles.heading}>
              {approved
                ? t('phoneSsh.session', 'Login approved')
                : matches && login.phase === 'verify'
                  ? t('phoneSsh.verified', 'Host key verified')
                  : t('phoneSsh.mismatch', 'Destination not enrolled')}
            </Text>
            <Text selectable style={styles.code}>
              {login.destination}
            </Text>
            {matches && (
              <Text selectable style={styles.code}>
                {identity.fingerprint}
              </Text>
            )}
            <Text style={styles.note}>
              {approved
                ? t('phoneSsh.ends', 'Connection ends by {{time}}', {
                    time: new Date(login.expiresAt).toLocaleTimeString(locale)
                  })
                : t('phoneSsh.expires', 'Request expires at {{time}}', {
                    time: new Date(login.expiresAt).toLocaleTimeString(locale)
                  })}
            </Text>
          </View>
          <View style={styles.card}>
            <Text style={styles.note}>
              {t('phoneSsh.unverified', 'Agent and task · unverified')}
            </Text>
            <Text style={styles.heading}>{login.agent}</Text>
            <Text style={styles.body}>{login.task}</Text>
          </View>
          <Text style={styles.body}>
            {t(
              'phoneSsh.scope',
              'Approval allows any commands on this connection for up to five minutes. Ending it may leave remote jobs running.'
            )}
          </Text>
          <ReadFirst key={login.id} style={styles.stack}>
            {matches && login.phase === 'verify' && (
              <SheetPrimaryButton
                icon={ScanFace}
                label={t('phoneSsh.approve', 'Approve with Face ID')}
                busy={busy}
                onPress={() => void run(() => session.approve(login, identity))}
              />
            )}
            <SheetSecondaryButton
              label={approved ? t('phoneSsh.end', 'End connection') : t('phoneSsh.deny', 'Deny')}
              disabled={busy}
              onPress={() => void run(() => session.stop(login, identity ?? null))}
            />
          </ReadFirst>
        </>
      ) : state && !identity ? (
        <>
          <Text style={styles.body}>
            {t(
              'phoneSsh.setup',
              'Enter one destination and its Ed25519 public host key from a trusted source. Anyone who can replace this key can impersonate the server.'
            )}
          </Text>
          <TextField
            label={t('phoneSsh.destination', 'Account and host')}
            value={destination}
            onChangeText={setDestination}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={320}
            placeholder={t('phoneSsh.destinationHint', 'user@host')}
            editable={!busy}
          />
          <TextField
            label={t('phoneSsh.hostKey', 'Host key')}
            value={hostKey}
            onChangeText={setHostKey}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={512}
            placeholder={t('phoneSsh.hostKeyHint', 'ssh-ed25519 …')}
            editable={!busy}
          />
          <SheetPrimaryButton
            label={t('phoneSsh.enroll', 'Create SSH key on this iPhone')}
            busy={busy}
            disabled={!destination || !hostKey}
            onPress={() => void run(() => session.enroll(destination.trim(), hostKey))}
          />
        </>
      ) : null}
      {(!state || (!!identity && (!login || approved))) && (
        <SheetSecondaryButton
          label={t('phoneSsh.check', 'Check for login')}
          busy={busy}
          onPress={() => void run(() => session.read())}
        />
      )}
      {identity && !login && (
        <EnrolledDestination
          identity={identity}
          phoneId={session.phoneId}
          busy={busy}
          onRemove={() => void run(() => session.remove())}
          onError={() => setError(true)}
        />
      )}
      {state && state.history.length > 0 && (
        <>
          <Text style={styles.note}>
            {t('phoneSsh.history', 'Recent decisions on this iPhone')}
          </Text>
          <ListGroup>
            {state.history.map(({ at, decision }) => (
              <ListRow
                key={at}
                title={decisions[decision]}
                value={new Date(at).toLocaleString(locale)}
              />
            ))}
          </ListGroup>
        </>
      )}
    </View>
  )
}

function EnrolledDestination({
  identity,
  phoneId,
  busy,
  onRemove,
  onError
}: {
  identity: NonNullable<PhoneLoginState['identity']>
  phoneId: string
  busy: boolean
  onRemove: () => void
  onError: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(sheet)
  const copy = useMobileCopyFeedback()
  function remove() {
    Alert.alert(
      t('phoneSsh.removeTitle', 'Remove this SSH key?'),
      t(
        'phoneSsh.removeNote',
        'Remove the public key from the server first. This deletes the key and decision history from this phone.'
      ),
      [
        { text: t('common.cancel', 'Cancel'), style: 'cancel' },
        {
          text: t('common.remove', 'Remove'),
          style: 'destructive',
          onPress: onRemove
        }
      ]
    )
  }

  const publicLine = 'ecdsa-sha2-nistp256 ' + identity.publicKey
  const loginId = phoneId + '.' + phoneSshPin(phoneId, identity)
  return (
    <>
      <View style={styles.card}>
        <Text style={styles.heading}>{t('phoneSsh.saved', 'Enrolled destination')}</Text>
        <Text selectable style={styles.code}>
          {identity.destination}
        </Text>
        <Text selectable style={styles.code}>
          {identity.fingerprint}
        </Text>
        <Text style={styles.note}>
          {t(
            'phoneSsh.install',
            'Install only the public key on the server. Use the login ID in the desktop command.'
          )}
        </Text>
      </View>
      <ListGroup>
        <ListRow
          title={
            copy.copiedText === publicLine
              ? copy.copiedLabel
              : t('phoneSsh.copyKey', 'Copy SSH public key')
          }
          onPress={() => void copy.copyText(publicLine, onError)}
        />
        <ListRow
          title={
            copy.copiedText === loginId ? copy.copiedLabel : t('phoneSsh.copyId', 'Copy login ID')
          }
          onPress={() => void copy.copyText(loginId, onError)}
        />
        <ListRow
          title={t('phoneSsh.remove', 'Remove SSH key')}
          destructive
          disabled={busy}
          onPress={remove}
        />
      </ListGroup>
    </>
  )
}

const sheet = themedStyleSheet((colors) => ({
  stack: { gap: spacing.md },
  card: {
    backgroundColor: colors.sheetGroup,
    padding: spacing.lg,
    borderRadius: radii.surface,
    gap: spacing.sm
  },
  heading: { ...type.sectionHeaderProminent, color: colors.textPrimary },
  code: { ...type.code, color: colors.textPrimary },
  body: { ...type.body, color: colors.textPrimary },
  note: { ...type.footnote, color: colors.textSecondary }
}))
