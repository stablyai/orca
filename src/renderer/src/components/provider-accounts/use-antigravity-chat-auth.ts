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
  skipsGoogleLogin: boolean
  error: string | null
  /** Reads the saved method again, as after a failed read. */
  retry: () => void
  pending: boolean
  /** False when the host or open form changed before the answer, so the caller stops there. */
  save: (value: unknown) => Promise<boolean>
  /** The method whose form is open; it closes when another host is shown. */
  editing: Exclude<AntigravityChatAuthMethod, 'oauth-personal'> | null
  edit: (method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'> | null) => void
}

/** Chats on these methods skip agy's Google login; Gemini Enterprise still signs in with it. */
export const chatsSkipGoogleLogin = (config: AntigravityChatAuthConfig | null): boolean =>
  config?.method === 'gemini-api-key' || config?.method === 'agent-platform'

const hostKey = (owner: RuntimeClientTarget): string =>
  owner.kind === 'local' ? '' : owner.environmentId

/** The host-wide chat sign-in method; `onApplied` follows every save the host took, form or not. */
export function useAntigravityChatAuth(
  owner: RuntimeClientTarget,
  enabled: boolean,
  onApplied: () => void
): AntigravityChatAuth {
  const applied = useRef(onApplied)
  useEffect(() => {
    applied.current = onApplied
  })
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
    failed?: boolean
  } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState<string | null>(null)
  const [editing, setEditing] = useState<{
    key: string
    method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'>
  } | null>(null)
  const reads = useRef(0)
  // The host and form a save started under; a later one makes its answer stale.
  const session = useRef<{ key: string | null; form: number }>({ key: null, form: 0 })
  useEffect(() => {
    const held = session.current
    held.key = key
    return () => {
      held.key = null
    }
  }, [key])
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
          // A failed re-read keeps this host's last answer, so an open form still knows the saved method.
          setRead((last) => ({
            key: environmentId ?? '',
            config: last?.key === (environmentId ?? '') ? last.config : null,
            failed: last?.key !== (environmentId ?? '') || !last.config,
            error: translate(
              'accounts.antigravity.settingsLoadFailed',
              "Quibo couldn't load your Antigravity sign-in settings. Try again."
            )
          }))
        }
      }
    )
    return () => {
      current = false
    }
  }, [supported, environmentId, attempt])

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
      const started = { ...session.current }
      const current = () =>
        session.current.key === started.key && session.current.form === started.form
      reads.current++
      setSaving(key)
      return callAntigravityChatAuthConfig(owner, config)
        .then((value) => {
          const next = resolveAntigravityChatAuthConfig(value)
          if (session.current.key === started.key) {
            reads.current++
            setRead({ key, config: next, error: null })
            applied.current()
          }
          return current()
        })
        .catch(() => {
          if (!current()) {
            return false
          }
          throw new Error(
            translate(
              'accounts.antigravity.settingsSaveFailed',
              "Quibo couldn't save your Antigravity sign-in settings. Try again."
            )
          )
        })
        .finally(() => setSaving((held) => (held === key ? null : held)))
    },
    [owner, key]
  )

  const current = read?.key === key ? read : null
  // A form opens only on the saved method, so it never saves over a project it hasn't read.
  return {
    otherMethods:
      supported && current && !current.failed
        ? keyAndAdc
          ? ['oauth-business', 'gemini-api-key', 'agent-platform']
          : ['oauth-business']
        : [],
    gateway: Boolean(detection?.gateway?.available),
    config: supported ? (current?.config ?? null) : null,
    skipsGoogleLogin: supported && chatsSkipGoogleLogin(current?.config ?? null),
    error: supported ? (current?.error ?? null) : null,
    retry: () => setAttempt((value) => value + 1),
    pending: saving === key,
    save,
    editing: supported && editing?.key === key ? editing.method : null,
    edit: (method) => {
      session.current.form++
      setEditing(method ? { key, method } : null)
    }
  }
}
