import { useEffect, useId, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AntigravityChatApiKeyStatus } from '../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import {
  resolveAntigravityChatAuthConfig,
  type AntigravityChatAuthConfig
} from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { Button } from '../ui/button'
import { antigravityChatAuthMethodLabel } from './AntigravityChatAuthMethodItems'
import { AntigravityChatApiKeyField } from './AntigravityChatApiKeyField'
import { AntigravityChatGcpFields } from './AntigravityChatGcpFields'
import type { AntigravityChatAuth, AntigravityChatAuthMethod } from './use-antigravity-chat-auth'
import { brandDisplayText } from '../../../../shared/quibo/display-text'

const ignore = (): void => {}

/** Sets up or edits one non-Google chat sign-in method. Nothing changes on the host until Save;
 *  Cancel leaves the saved method as it was. */
export function AntigravityChatAuthMethodForm({
  owner,
  auth,
  method,
  onSaved
}: {
  owner: RuntimeClientTarget
  auth: AntigravityChatAuth
  method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'>
  /** `applied`: the method was saved, not only its key; the hook re-reads accounts for that. */
  onSaved: (applied: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const saved: AntigravityChatAuthConfig | null =
    auth.config?.method === method ? auth.config : null
  const [project, setProject] = useState(saved?.gcpProject ?? '')
  const [location, setLocation] = useState(saved?.gcpLocation ?? '')
  const [keyStatus, setKeyStatus] = useState<AntigravityChatApiKeyStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [keySaving, setKeySaving] = useState(false)
  const [keyPasted, setKeyPasted] = useState(false)
  const busy = auth.pending || keySaving
  // A form account search unmounted mid-save leaves its successor open.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const draft = {
    method,
    ...(project.trim() ? { gcpProject: project.trim() } : {}),
    ...(location.trim() ? { gcpLocation: location.trim() } : {})
  }
  let complete = true
  try {
    resolveAntigravityChatAuthConfig(draft)
  } catch {
    complete = false
  }
  const close = (applied: boolean): void => {
    onSaved(applied)
    if (mounted.current) {
      auth.edit(null)
    }
  }
  const submit = (): void => {
    setError(null)
    auth.save(draft).then(
      (current) => current && close(true),
      (cause: unknown) =>
        setError(brandDisplayText(cause instanceof Error ? cause.message : String(cause)))
    )
  }
  const apiKey = method === 'gemini-api-key'
  // Saving the key already moves chats on an active key method to it; only a switch applies.
  const keySaved = (): void => (saved ? close(false) : submit())
  // A pasted key saves with its own button; Save here only adopts a key the host already has.
  const showSave = apiKey
    ? keyStatus !== null &&
      ((keyStatus.inEnvironment && !keyStatus.saved) || (keyStatus.saved && !saved))
    : true
  return (
    <div data-settings-row="" data-chat-auth-form={method} className="space-y-3 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium">{antigravityChatAuthMethodLabel(method, t)}</p>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => auth.edit(null)}
        >
          {t('accounts.antigravity.chatCancel', 'Cancel')}
        </Button>
      </div>
      {apiKey ? (
        <AntigravityChatApiKeyField
          owner={owner}
          disabled={auth.pending}
          replacing={Boolean(saved)}
          onStatus={setKeyStatus}
          onPending={setKeySaving}
          onDraft={setKeyPasted}
          onSaved={keySaved}
        />
      ) : (
        <AntigravityChatGcpFields
          id={id}
          project={project}
          location={location}
          optional={method === 'agent-platform'}
          disabled={auth.pending}
          onProject={(value) => {
            setProject(value)
            setError(null)
          }}
          onLocation={(value) => {
            setLocation(value)
            setError(null)
          }}
          onCommit={ignore}
        />
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {showSave ? (
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            disabled={busy || !complete || keyPasted}
            onClick={submit}
          >
            {t('accounts.antigravity.apiKeySave', 'Save')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
