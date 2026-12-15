import { useEffect, useState } from 'react'
import { Alert, Platform } from 'react-native'
import { OrcaSecretKeys } from './terminal-secret-store'
import { translate } from '../../i18n/mobile-i18n'
import type { TerminalLiveAccessoryInput } from '../live-input/terminal-live-accessory-input'
import type { CustomKey } from './terminal-custom-keys'

export function useSecretKeyAvailability(visible: boolean): boolean {
  const [secretAvailable, setSecretAvailable] = useState(false)
  useEffect(() => {
    if (!visible) {
      setSecretAvailable(false)
      return
    }
    let current = true
    void canStoreSecretKeys().then((available) => {
      if (current) {
        setSecretAvailable(available)
      }
    })
    return () => {
      current = false
    }
  }, [visible])

  return secretAvailable
}

async function canStoreSecretKeys(): Promise<boolean> {
  try {
    return await Promise.resolve(OrcaSecretKeys?.canAuthenticate() ?? false)
  } catch {
    return false
  }
}

function promptTitle(label: string): string {
  return translate('components.customKeyModal.secretPrompt', 'Unlock “{{label}}”', { label })
}

export async function storeSecretKey(id: string, label: string, value: string): Promise<void> {
  if (!OrcaSecretKeys) {
    throw new Error('Secret keys need a newer Orca build')
  }
  await OrcaSecretKeys.storeSecret(id, value, Platform.OS === 'web' ? label : promptTitle(label))
}

export async function deleteSecretKey(id: string): Promise<void> {
  if (!OrcaSecretKeys) {
    return
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await OrcaSecretKeys.deleteSecret(id)
      return
    } catch {
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    }
  }
  Alert.alert(
    translate(
      'components.customKeyModal.secretCleanupFailed',
      'Could not remove the encrypted secret from this device.'
    )
  )
}

// Only the native shell resolves a secret to bytes.
export async function resolveCustomKeyInput(
  key: CustomKey,
  destination: string
): Promise<TerminalLiveAccessoryInput> {
  if (!key.secret) {
    return { bytes: key.bytes }
  }
  if (Platform.OS === 'web' || !OrcaSecretKeys) {
    throw Object.assign(new Error('Secret keys need a newer Orca build'), {
      code: 'ERR_AUTH_UNAVAILABLE'
    })
  }
  const value = await OrcaSecretKeys.readSecret(key.id, promptTitle(key.label), destination)
  return { bytes: key.enter ? `${value}\r` : value, secret: true }
}

export function reportSecretKeyError(key: CustomKey, error: unknown): void {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
  if (code === 'ERR_AUTH_CANCELLED') {
    return
  }
  const message =
    code === 'ERR_SEND_FAILED'
      ? translate(
          'components.customKeyModal.secretSendFailed',
          'Could not confirm delivery. Check the terminal before trying again.'
        )
      : code === 'ERR_SECRET_INVALIDATED' || code === 'ERR_SECRET_MISSING'
        ? translate(
            'components.customKeyModal.secretInvalidated',
            'This secret can no longer be unlocked (biometrics changed?). Delete the key and add it again.'
          )
        : code === 'ERR_AUTH_UNAVAILABLE'
          ? translate(
              'components.customKeyModal.secretUnavailable',
              'Set up a fingerprint, face unlock, or screen lock to use secret keys.'
            )
          : translate(
              'components.customKeyModal.secretFailed',
              'Authentication failed, so nothing was sent.'
            )
  Alert.alert(key.label, message)
}
