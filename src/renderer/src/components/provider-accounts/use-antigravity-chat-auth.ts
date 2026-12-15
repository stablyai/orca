import { useCallback, useEffect, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useAntigravityChatAuthDetection } from '@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection'
import { callAntigravityChatAuthConfig } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  ANTIGRAVITY_CHAT_AUTH_CONFIG_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY
} from '../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AntigravityChatAuthConfigError,
  resolveAntigravityChatAuthConfig,
  type AntigravityChatAuthConfig
} from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'

export type AntigravityChatAuthMethod = AntigravityChatAuthConfig['method']

export type AntigravityChatAuth = {
  /** The methods besides a Google account this host's chats can sign in with; empty on older hosts. */
  otherMethods: readonly AntigravityChatAuthMethod[]
  gateway: boolean
  /** The host's saved method; null until read, or when the read failed. */
  config: AntigravityChatAuthConfig | null
  error: string | null
  pending: boolean
  save: (value: unknown) => Promise<boolean>
  /** The method whose form is open; it closes when another host is shown. */
  editing: Exclude<AntigravityChatAuthMethod, 'oauth-personal'> | null
  edit: (method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'> | null) => void
}

const hostKey = (owner: RuntimeClientTarget): string =>
  owner.kind === 'local' ? '' : owner.environmentId

/** The host-wide method Antigravity chats sign in with, read once per host and saved on request. */
export function useAntigravityChatAuth(
  owner: RuntimeClientTarget,
  enabled: boolean
): AntigravityChatAuth {
  const supported =
    useStructuredAgentSessionHostCapabilityState(
      enabled ? owner : null,
      ANTIGRAVITY_CHAT_AUTH_CONFIG_RUNTIME_CAPABILITY
    ) === 'supported'
  const keyAndAdc =
    useStructuredAgentSessionHostCapabilityState(
      supported ? owner : null,
      ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY
    ) === 'supported'
  const detection = useAntigravityChatAuthDetection(supported ? owner : null)
  const key = hostKey(owner)
  // State carries its host so another host's answer never shows for this one.
  const [read, setRead] = useState<{
    key: string
    config: AntigravityChatAuthConfig | null
    error: string | null
  } | null>(null)
  const [pending, setPending] = useState(false)
  const [editing, setEditing] = useState<{
    key: string
    method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'>
  } | null>(null)
  const reads = useRef(0)
  const saving = useRef<Promise<boolean> | null>(null)
  const environmentId = owner.kind === 'environment' ? owner.environmentId : null

  useEffect(() => {
    if (!supported) {
      return
    }
    let current = true
    const read = ++reads.current
    const target: RuntimeClientTarget =
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    callAntigravityChatAuthConfig(target).then(
      (config) => {
        if (current && read === reads.current) {
          setRead({
            key: environmentId ?? '',
            config: config ?? null,
            error: config
              ? null
              : translate(
                  'accounts.antigravity.settingsIncomplete',
                  'Choose an Antigravity account type and enter its Google Cloud project and location.'
                )
          })
        }
      },
      () => {
        if (current && read === reads.current) {
          setRead({
            key: environmentId ?? '',
            config: null,
            error: translate(
              'accounts.antigravity.settingsLoadFailed',
              "Orca couldn't load your Antigravity sign-in settings. Try again."
            )
          })
        }
      }
    )
    return () => {
      current = false
    }
  }, [supported, environmentId])

  const save = useCallback(
    (value: unknown): Promise<boolean> => {
      let config: AntigravityChatAuthConfig
      try {
        config = resolveAntigravityChatAuthConfig(value)
      } catch (cause) {
        return Promise.reject(
          cause instanceof AntigravityChatAuthConfigError
            ? new Error(
                translate(
                  'accounts.antigravity.errors.missingGcpFields',
                  'Enter a Google Cloud project and location.'
                )
              )
            : cause
        )
      }
      if (saving.current) {
        return saving.current
      }
      reads.current++
      setPending(true)
      const result = callAntigravityChatAuthConfig(owner, config)
        .then((value) => {
          const next = resolveAntigravityChatAuthConfig(value)
          reads.current++
          setRead({ key, config: next, error: null })
          return true
        })
        .catch(() => {
          throw new Error(
            translate(
              'accounts.antigravity.settingsSaveFailed',
              "Orca couldn't save your Antigravity sign-in settings. Try again."
            )
          )
        })
        .finally(() => {
          saving.current = null
          setPending(false)
        })
      saving.current = result
      return result
    },
    [owner, key]
  )

  const current = read?.key === key ? read : null
  return {
    otherMethods: supported
      ? keyAndAdc
        ? ['oauth-business', 'gemini-api-key', 'agent-platform']
        : ['oauth-business']
      : [],
    gateway: Boolean(detection?.gateway?.available),
    config: supported ? (current?.config ?? null) : null,
    error: supported ? (current?.error ?? null) : null,
    pending,
    save,
    editing: supported && editing?.key === key ? editing.method : null,
    edit: (method) => setEditing(method ? { key, method } : null)
  }
}
