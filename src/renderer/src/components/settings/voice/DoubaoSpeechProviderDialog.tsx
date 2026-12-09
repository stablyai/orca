import { useEffect, useRef, useState } from 'react'
import { Loader2, Lock } from 'lucide-react'
import { toast } from 'sonner'
import type {
  DoubaoSpeechAuthMode,
  DoubaoSpeechCredentials,
  DoubaoSpeechCredentialsSummary
} from '../../../../../shared/speech/speech-types'
import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'

const RESOURCE_CHOICES = [
  'volc.seedasr.sauc.duration',
  'volc.seedasr.sauc.concurrent',
  'volc.bigasr.sauc.duration',
  'volc.bigasr.sauc.concurrent'
] as const
const DEFAULT_RESOURCE_ID = RESOURCE_CHOICES[0]

function isAuthMode(value: string): value is DoubaoSpeechAuthMode {
  return value === 'api-key' || value === 'app-token'
}

type Props = {
  open: boolean
  configured: DoubaoSpeechCredentialsSummary | null
  credentialExists: boolean
  credentialReadable: boolean
  credentialStatusLoaded: boolean
  pendingModelId: string | null
  onOpenChange: (open: boolean) => void
  onSaved: (
    result: {
      provider: DoubaoSpeechCredentialsSummary | null
      protection: SecretAtRestProtection | null
    },
    modelId: string | null
  ) => void
  onCleared: () => void
}

function emptyDraft(configured: DoubaoSpeechCredentialsSummary | null): DoubaoSpeechCredentials {
  return {
    authMode: configured?.authMode ?? 'api-key',
    apiKey: '',
    appKey: '',
    accessKey: '',
    resourceId: configured?.resourceId ?? DEFAULT_RESOURCE_ID
  }
}

function withPending(
  setPending: (pending: boolean) => void,
  action: () => Promise<void>
): Promise<void> {
  setPending(true)
  return action().finally(() => setPending(false))
}

export function DoubaoSpeechProviderDialog({
  open,
  configured,
  credentialExists,
  credentialReadable,
  credentialStatusLoaded,
  pendingModelId,
  onOpenChange,
  onSaved,
  onCleared
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(() => emptyDraft(configured))
  const [pending, setPending] = useState(false)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (open && !wasOpen.current) {
      setDraft(emptyDraft(configured))
    }
    wasOpen.current = open
  }, [configured, open])

  const keepsSavedCredential = configured?.authMode === draft.authMode
  const credentialsPresent =
    draft.authMode === 'api-key'
      ? Boolean(draft.apiKey.trim() || keepsSavedCredential)
      : Boolean((draft.appKey.trim() && draft.accessKey.trim()) || keepsSavedCredential)
  const isPreset = RESOURCE_CHOICES.some((resourceId) => resourceId === draft.resourceId)
  const save = (event: React.FormEvent): void => {
    event.preventDefault()
    if (
      pending ||
      !credentialStatusLoaded ||
      (credentialExists && !credentialReadable) ||
      !draft.resourceId.trim() ||
      !credentialsPresent
    ) {
      return
    }
    void withPending(setPending, async () => {
      try {
        const result = await window.api.speech.saveDoubaoCredentials(draft)
        onSaved(result, pendingModelId)
        toast.success(t('components.settings.voice.doubao.saved', 'Doubao credentials saved'))
        onOpenChange(false)
      } catch (error) {
        toast.error(
          readIpcErrorMessage(error) ??
            t('components.settings.voice.doubao.saveFailed', 'Could not verify or save credentials')
        )
      }
    })
  }

  const clear = (): void => {
    if (pending) {
      return
    }
    void withPending(setPending, async () => {
      try {
        await window.api.speech.clearDoubaoCredentials()
        onCleared()
        toast.success(t('components.settings.voice.doubao.cleared', 'Doubao credentials cleared'))
        onOpenChange(false)
      } catch (error) {
        toast.error(
          readIpcErrorMessage(error) ??
            t('components.settings.voice.doubao.clearFailed', 'Could not clear credentials')
        )
      }
    })
  }

  const setAuthMode = (authMode: DoubaoSpeechAuthMode): void => {
    setDraft((current) => ({
      ...current,
      authMode,
      apiKey: '',
      appKey: '',
      accessKey: ''
    }))
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !pending && onOpenChange(nextOpen)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t('components.settings.voice.doubao.title', 'Doubao Real-time')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.settings.voice.doubao.description',
              'Live audio is sent to Volcengine while this model is selected. Credentials are verified before they are saved.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(event) => void save(event)}>
          <div className="space-y-2">
            <Label id="doubao-auth-mode-label">
              {t('components.settings.voice.doubao.authMode', 'Authentication')}
            </Label>
            <Select
              value={draft.authMode}
              onValueChange={(value) => {
                if (isAuthMode(value)) {
                  setAuthMode(value)
                }
              }}
              disabled={pending}
            >
              <SelectTrigger size="sm" aria-labelledby="doubao-auth-mode-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="api-key">
                  {t('components.settings.voice.doubao.apiKeyMode', 'API Key')}
                </SelectItem>
                <SelectItem value="app-token">
                  {t('components.settings.voice.doubao.appTokenMode', 'App ID + Access Token')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          {draft.authMode === 'api-key' ? (
            <div className="space-y-2">
              <Label htmlFor="doubao-api-key">
                {t('components.settings.voice.doubao.apiKey', 'API Key')}
              </Label>
              <Input
                id="doubao-api-key"
                type="password"
                value={draft.apiKey}
                placeholder={
                  keepsSavedCredential
                    ? t('components.settings.voice.doubao.savedCredential', 'Saved credential kept')
                    : t('components.settings.voice.doubao.apiKeyPlaceholder', 'Paste your API key')
                }
                disabled={pending}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, apiKey: event.target.value }))
                }
              />
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="doubao-app-key">
                  {t('components.settings.voice.doubao.appId', 'App ID')}
                </Label>
                <Input
                  id="doubao-app-key"
                  type="password"
                  value={draft.appKey}
                  placeholder={
                    keepsSavedCredential
                      ? t(
                          'components.settings.voice.doubao.savedCredential',
                          'Saved credential kept'
                        )
                      : t('components.settings.voice.doubao.appIdPlaceholder', 'Paste your App ID')
                  }
                  disabled={pending}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, appKey: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="doubao-access-key">
                  {t('components.settings.voice.doubao.accessToken', 'Access Token')}
                </Label>
                <Input
                  id="doubao-access-key"
                  type="password"
                  value={draft.accessKey}
                  placeholder={
                    keepsSavedCredential
                      ? t(
                          'components.settings.voice.doubao.savedCredential',
                          'Saved credential kept'
                        )
                      : t(
                          'components.settings.voice.doubao.accessTokenPlaceholder',
                          'Paste your access token'
                        )
                  }
                  disabled={pending}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, accessKey: event.target.value }))
                  }
                />
              </div>
            </>
          )}
          <div className="space-y-2">
            <Label id="doubao-resource-label">
              {t('components.settings.voice.doubao.resourceId', 'Resource ID')}
            </Label>
            <Select
              value={isPreset ? draft.resourceId : 'custom'}
              onValueChange={(value) =>
                setDraft((current) => ({
                  ...current,
                  resourceId: value === 'custom' ? '' : value
                }))
              }
              disabled={pending}
            >
              <SelectTrigger size="sm" aria-labelledby="doubao-resource-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RESOURCE_CHOICES.map((id) => (
                  <SelectItem key={id} value={id}>
                    {id === 'volc.seedasr.sauc.duration'
                      ? t(
                          'components.settings.voice.doubao.seedDuration',
                          'Seed ASR 2.0 · Duration'
                        )
                      : id === 'volc.seedasr.sauc.concurrent'
                        ? t(
                            'components.settings.voice.doubao.seedConcurrent',
                            'Seed ASR 2.0 · Concurrent'
                          )
                        : id === 'volc.bigasr.sauc.duration'
                          ? t(
                              'components.settings.voice.doubao.bigDuration',
                              'BigASR 1.0 · Duration'
                            )
                          : t(
                              'components.settings.voice.doubao.bigConcurrent',
                              'BigASR 1.0 · Concurrent'
                            )}
                  </SelectItem>
                ))}
                <SelectItem value="custom">
                  {t('components.settings.voice.doubao.customResource', 'Custom')}
                </SelectItem>
              </SelectContent>
            </Select>
            {!isPreset ? (
              <Input
                aria-label={t(
                  'components.settings.voice.doubao.customResourceId',
                  'Custom resource ID'
                )}
                value={draft.resourceId}
                placeholder={t(
                  'components.settings.voice.doubao.customResourcePlaceholder',
                  'volc.seedasr.sauc.duration'
                )}
                disabled={pending}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, resourceId: event.target.value }))
                }
              />
            ) : null}
          </div>
          {credentialExists && !credentialReadable ? (
            <p role="alert" className="text-xs text-status-warning">
              {t(
                'components.settings.voice.doubao.credentialsUnreadable',
                'Saved credentials cannot be read by this Orca. Forget them before setting up Doubao again.'
              )}
            </p>
          ) : null}
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
            <Lock className="size-3 shrink-0" />
            {t(
              'components.settings.voice.doubao.storage',
              'Credentials are stored in Orca on this host and encrypted when an OS keyring is available.'
            )}
          </p>
          <DialogFooter>
            {credentialExists ? (
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => void clear()}
              >
                {t('components.settings.voice.doubao.clear', 'Clear credentials')}
              </Button>
            ) : null}
            <Button
              type="submit"
              disabled={
                pending ||
                !credentialStatusLoaded ||
                (credentialExists && !credentialReadable) ||
                !draft.resourceId.trim() ||
                !credentialsPresent
              }
            >
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              {pending
                ? t('components.settings.voice.doubao.verifying', 'Verifying…')
                : t('components.settings.voice.doubao.save', 'Save and verify')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
