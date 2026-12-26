import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Alert, View, ActivityIndicator, KeyboardAvoidingView, ScrollView } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { Check, CircleAlert } from 'lucide-react-native'
import { spacing } from '../../../src/theme/mobile-theme'
import { MobileStateView } from '../../../src/components/feedback/MobileStateView'
import { NavBarButton } from '../../../src/components/nav-bar/NavBarButton'
import { themedStyleSheet, useThemedStyles } from '../../../src/theme/themed-styles'
import { useMobileColors } from '../../../src/theme/use-mobile-color-scheme'
import { subscribeHostListLoadRevision } from '../../../src/host-catalog/host-list-load-sharing'
import { loadHosts, updateHostNameAndEndpoint } from '../../../src/host-catalog/host-store'
import { HostAddressSection } from '../../../src/host-screen/identity/HostAddressSection'
import {
  useForgetHostClient,
  useHostClient,
  usePrimeHosts,
  useRefreshHostClient
} from '../../../src/transport/connection/host-client-hooks'
import { removeHostAndCloseClient } from '../../../src/host-catalog/host-removal-lifecycle'
import { useHostDisplay } from '../../../src/host-descriptors/use-host-display'
import { leaveHostRoute } from '../../../src/host-route-exit'
import { ConfirmModal } from '../../../src/components/sheets/ConfirmModal'
import { ListRow } from '../../../src/components/list/ListGroup'
import { TextField } from '../../../src/components/composer-input/TextField'
import { groupFieldStylesSheet } from '../../../src/components/composer-input/composer-input-styles'
import type { HostEdits } from '../../../src/host-catalog/host-addresses'
import type { HostProfile } from '../../../src/host-catalog/host-profile'
import { hostOs } from '../../../src/platform/host-os'
import { translate } from '../../../src/i18n/mobile-i18n'
import { useMobileTranslation } from '../../../src/i18n/use-mobile-translation'
import {
  SettingsNavBar,
  SettingsNote,
  SettingsSection,
  settingsScreenStylesSheet
} from '../../../src/settings/settings-screen-frame'
import { HostUpdatesSection } from '../../../src/host-screen/identity/updates/HostUpdatesSection'
import { TransientToast, useTransientToast } from '../../../src/components/feedback/TransientToast'

export default function EditHostScreen() {
  const styles = useThemedStyles(stylesSheet)
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const settingsScreenStyles = useThemedStyles(settingsScreenStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { hostId, update } = useLocalSearchParams<{ hostId: string; update?: string }>()
  const primeHosts = usePrimeHosts()
  const refreshHostClient = useRefreshHostClient()
  const forgetHostClient = useForgetHostClient()
  const hostConnection = useHostClient(hostId)
  const { message: toastMessage, showToast } = useTransientToast()
  const queryClient = useQueryClient()

  const [host, setHost] = useState<HostProfile | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const hostTitle = useHostDisplay(host).title
  // Ref blocks re-entry before async setSaving rerenders.
  const savingRef = useRef(false)
  const routeRevision = useRef(0)
  const leave = () => {
    routeRevision.current += 1
    router.back()
  }

  const load = useCallback(
    async (revision: number) => {
      if (!hostId) {
        setLoadError(translate('host.edit.computerNotFound', 'This computer isn’t on this phone.'))
        return
      }
      try {
        const hosts = await loadHosts()
        if (revision !== routeRevision.current) {
          return
        }
        const found = hosts.find((h) => h.id === hostId) ?? null
        if (!found) {
          setLoadError(translate('host.edit.computerRemoved', 'This computer was removed.'))
          setHost(null)
          return
        }
        setHost(found)
        // The field edits the phone's override; an empty field means "use the desktop's name".
        setName(found.personalName ?? '')
        setLoadError(null)
      } catch (err) {
        if (revision !== routeRevision.current) {
          return
        }
        setLoadError(
          err instanceof Error
            ? err.message
            : translate('host.edit.couldNotLoad', 'Couldn’t load this computer.')
        )
        setHost(null)
      }
    },
    [hostId]
  )

  useEffect(() => {
    const revision = ++routeRevision.current
    setHost(null)
    setLoadError(null)
    setSaveError(null)
    savingRef.current = false
    setSaving(false)
    void load(revision)
    // Refresh connection history without overwriting the name draft.
    const unsubscribe = subscribeHostListLoadRevision(() => {
      void loadHosts()
        .then((hosts) => {
          const latest = hosts.find((entry) => entry.id === hostId)
          if (latest && revision === routeRevision.current) {
            setHost((current) => (current?.publicKeyB64 === latest.publicKeyB64 ? latest : current))
          }
        })
        .catch(() => {})
    })
    return () => {
      unsubscribe()
      routeRevision.current += 1
    }
  }, [load, hostId])

  const nameTrimmed = name.trim()
  const nameChanged = host != null && nameTrimmed !== (host.personalName ?? '')
  const canSave = nameChanged && !saving

  async function saveEdits(updates: HostEdits) {
    if (!host || host.id !== hostId || savingRef.current) {
      return
    }
    if (
      (updates.endpoint === null && host.directEndpointOrigin === 'host') ||
      (updates.endpoint === host.endpoint && host.directEndpointOrigin === 'manual')
    ) {
      return
    }
    const revision = routeRevision.current
    savingRef.current = true
    setSaving(true)
    setSaveError(null)
    try {
      await updateHostNameAndEndpoint(host.id, updates)
      if (updates.endpoint !== undefined) {
        // Reopen from the committed profile, including a change of mode at the same address.
        refreshHostClient(host.id)
      }
      try {
        const hosts = await loadHosts()
        primeHosts(hosts)
      } catch {
        // The edit is durable even if refreshing the cache fails.
      }
      if (revision === routeRevision.current && updates.personalName !== undefined) {
        leave()
      }
    } catch (err) {
      if (revision === routeRevision.current) {
        setSaveError(
          err instanceof Error
            ? err.message
            : t('host.edit.couldNotSave', 'Couldn’t save this computer.')
        )
      }
    } finally {
      if (revision === routeRevision.current) {
        savingRef.current = false
        setSaving(false)
      }
    }
  }

  function saveName() {
    if (canSave) {
      void saveEdits({ personalName: nameTrimmed || null })
    }
  }

  async function handleRemove() {
    if (!host) {
      return
    }
    try {
      await removeHostAndCloseClient(host.id, forgetHostClient, queryClient)
    } catch {
      setConfirmRemove(true)
      Alert.alert(
        t('home.screen.removeComputerFailed', 'Couldn’t remove computer'),
        t('home.screen.tryAgain', 'Please try again.')
      )
      return
    }
    routeRevision.current += 1
    leaveHostRoute(router)
  }

  return (
    <View style={[settingsScreenStyles.container, { paddingTop: insets.top }]}>
      <SettingsNavBar
        onBack={leave}
        title={t('host.edit.editComputer', 'Edit computer')}
        trailing={
          <NavBarButton
            icon={Check}
            onPress={saveName}
            disabled={!canSave}
            accessibilityLabel={t('host.edit.save', 'Save')}
          />
        }
      />

      {loadError ? (
        <MobileStateView
          icon={CircleAlert}
          title={loadError}
          action={{ label: t('host.edit.goBack', 'Go back'), onPress: leave }}
        />
      ) : !host ? (
        <View style={styles.loadingState}>
          <ActivityIndicator color={colors.textSecondary} />
        </View>
      ) : (
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={hostOs() === 'ios' ? 'padding' : undefined}
        >
          <ScrollView
            contentContainerStyle={[
              settingsScreenStyles.scrollContent,
              { paddingBottom: insets.bottom + spacing.xl }
            ]}
            keyboardShouldPersistTaps="handled"
          >
            <HostAddressSection
              key={host.id}
              host={host}
              client={hostConnection.client}
              saving={saving}
              onSelect={(endpoint) => void saveEdits({ endpoint })}
              onPin={(address, pinned) => void saveEdits({ pin: { address, pinned } })}
            >
              <TextField
                key="name"
                label={t('host.edit.name', 'Name')}
                value={name}
                onChangeText={(value) => {
                  setName(value)
                  setSaveError(null)
                }}
                // An empty name falls back to the one the host reports, which the placeholder shows.
                placeholder={host.lastKnownMachineName ?? t('host.edit.name', 'Name')}
                autoCapitalize="words"
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={saveName}
                style={groupFieldStyles.line}
              />
            </HostAddressSection>
            {saveError ? <SettingsNote error>{saveError}</SettingsNote> : null}

            <HostUpdatesSection
              hostId={host.id}
              hostName={hostTitle}
              client={hostConnection.client}
              online={hostConnection.state === 'connected'}
              showToast={showToast}
              openUpdate={update === 'orca'}
            />

            <SettingsSection>
              <ListRow
                key="remove"
                title={t('host.edit.removeComputer', 'Remove computer')}
                destructive
                disabled={saving}
                onPress={() => setConfirmRemove(true)}
              />
            </SettingsSection>
          </ScrollView>
        </KeyboardAvoidingView>
      )}
      <TransientToast message={toastMessage} bottomInset={insets.bottom} />
      <ConfirmModal
        visible={confirmRemove}
        title={t('home.screen.removeComputerTitle', 'Remove computer')}
        message={t(
          'home.screen.removeComputerMessage',
          'Remove “{{name}}”? You can pair it again later.',
          {
            name: hostTitle
          }
        )}
        confirmLabel={t('common.remove', 'Remove')}
        destructive
        onConfirm={() => void handleRemove()}
        onCancel={() => setConfirmRemove(false)}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  flex: {
    flex: 1
  },
  loadingState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
