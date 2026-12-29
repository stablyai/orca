import { errorMessage } from '#shared/errors/error-message'
import { useEffect, useId, useRef, useState } from 'react'
import { LoaderCircle, Lock, TriangleAlert } from 'lucide-react'
import type { ItsaplanFailure, ItsaplanResult } from '#shared/itsaplan/itsaplan-types'
import type {
  ItsaplanConnectArgs,
  ItsaplanConnectResult
} from '@/runtime/itsaplan/runtime-itsaplan-host-client'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { isLoopbackHttpUrl } from '#shared/workspace/ports/localhost-worktree-labels'
import { useMountedRef } from '@/hooks/useMountedRef'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'

/** An explicitly picked host that takes the key, in place of the default host. */
export type ItsaplanConnectDialogHost = {
  label: string
  remote: boolean
  connect: (args: ItsaplanConnectArgs) => Promise<ItsaplanConnectResult>
  detectApiUrl: (appUrl: string) => Promise<ItsaplanResult<{ appUrl: string; apiUrl: string }>>
}

type ItsaplanConnectDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  host?: ItsaplanConnectDialogHost
}

type ConnectState = 'idle' | 'connecting' | 'error'

function failureMessage(failure: ItsaplanFailure, t: Translate): string {
  switch (failure.error) {
    case 'invalidUrl':
      return t(
        'components.itsaplanConnectDialog.errors.invalidUrl',
        "Enter a valid It's a Plan URL."
      )
    case 'apiNotFound':
      return t(
        'components.itsaplanConnectDialog.errors.apiNotFound',
        'Could not find the API for this URL. Enter the API URL manually.'
      )
    case 'invalidApiKey':
      return t(
        'components.itsaplanConnectDialog.errors.invalidApiKey',
        'API key invalid. Check the key and try again.'
      )
    case 'unreachable':
      return t(
        'components.itsaplanConnectDialog.errors.unreachable',
        "Could not reach It's a Plan. Check the URL and your network."
      )
    case 'forbidden':
    case 'notConnected':
    case 'notFound':
    case 'rateLimited':
    case 'requestFailed':
      return failure.message
  }
}

function sendsKeyUnencrypted(url: string): boolean {
  return /^http:\/\//i.test(url.trim()) && !isLoopbackHttpUrl(url.trim())
}

export function ItsaplanConnectDialog(props: ItsaplanConnectDialogProps): React.JSX.Element {
  const settings = useAppStoreKey('settings')
  const defaultHost = defaultScopeHost(settings)
  const defaultHostKey = defaultHost.kind === 'environment' ? defaultHost.environmentId : 'local'
  // Without a picked host the key goes to the default host, so a new default discards the draft.
  const formKey = props.host ? 'picked' : defaultHostKey
  return <ItsaplanConnectForm key={formKey} {...props} />
}

function ItsaplanConnectForm({
  open,
  onOpenChange,
  host
}: ItsaplanConnectDialogProps): React.JSX.Element {
  const t = useTranslate()
  const connectItsaplan = appStoreActions.connectItsaplan
  const detectItsaplanApiUrl = appStoreActions.detectItsaplanApiUrl
  const mountedRef = useMountedRef()
  const appUrlId = useId()
  const apiKeyId = useId()
  const apiUrlId = useId()
  const errorId = useId()

  const [appUrl, setAppUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [apiUrl, setApiUrl] = useState('')
  const [apiUrlEdited, setApiUrlEdited] = useState(false)
  const [state, setState] = useState<ConnectState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [detecting, setDetecting] = useState(false)
  // Why: an edit, a connect or a close makes an in-flight detection stale, so its result is dropped.
  const detectRunRef = useRef(0)
  const cancelDetection = (): void => {
    detectRunRef.current += 1
    setDetecting(false)
  }
  useEffect(() => {
    if (!open) {
      detectRunRef.current += 1
    }
  }, [open])

  // Clear the key and errors before paint on each open so prior credentials cannot flash.
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) {
      setAppUrl('')
      setApiKey('')
      setApiUrl('')
      setApiUrlEdited(false)
      setState('idle')
      setError(null)
      setDetecting(false)
    }
  }

  const canSubmit = Boolean(appUrl.trim()) && Boolean(apiKey.trim()) && state !== 'connecting'

  const clearErrorOnEdit = (): void => {
    if (state === 'error') {
      setState('idle')
      setError(null)
    }
  }

  const handleOpenChange = (nextOpen: boolean): void => {
    if (state !== 'connecting') {
      onOpenChange(nextOpen)
    }
  }

  const isDraftDirty = (): boolean => appUrl !== '' || apiKey !== '' || apiUrl !== ''
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(isDraftDirty)

  const handleAppUrlBlur = async (): Promise<void> => {
    const trimmed = appUrl.trim()
    if (!trimmed || apiUrlEdited || detecting || state === 'connecting') {
      return
    }
    const run = ++detectRunRef.current
    setDetecting(true)
    try {
      const result = await (host ? host.detectApiUrl(trimmed) : detectItsaplanApiUrl(trimmed))
      if (!mountedRef.current || run !== detectRunRef.current) {
        return
      }
      setDetecting(false)
      if (result.ok) {
        setAppUrl(result.appUrl)
        setApiUrl(result.apiUrl)
        return
      }
      setState('error')
      setError(failureMessage(result, t))
    } catch (caught) {
      if (mountedRef.current && run === detectRunRef.current) {
        setDetecting(false)
        setState('error')
        setError(errorMessage(caught))
      }
    }
  }

  const handleConnect = async (): Promise<void> => {
    const trimmedAppUrl = appUrl.trim()
    const trimmedApiKey = apiKey.trim()
    const trimmedApiUrl = apiUrl.trim()
    if (!trimmedAppUrl || !trimmedApiKey || state === 'connecting') {
      return
    }
    cancelDetection()
    setState('connecting')
    setError(null)
    try {
      const args = {
        appUrl: trimmedAppUrl,
        ...(trimmedApiUrl ? { apiUrl: trimmedApiUrl } : {}),
        apiKey: trimmedApiKey
      }
      const result = await (host ? host.connect(args) : connectItsaplan(args))
      if (!mountedRef.current) {
        return
      }
      if (result.ok) {
        setAppUrl('')
        setApiKey('')
        setApiUrl('')
        setApiUrlEdited(false)
        setState('idle')
        onOpenChange(false)
        return
      }
      setState('error')
      setError(failureMessage(result, t))
    } catch (caught) {
      if (mountedRef.current) {
        setState('error')
        setError(
          caught instanceof Error
            ? caught.message
            : t('components.itsaplanConnectDialog.errors.connectionFailed', 'Connection failed')
        )
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        overlayClassName="z-[110]"
        className="z-[120] sm:max-w-md"
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader>
          <DialogTitle>
            {t('components.itsaplanConnectDialog.title', "Connect It's a Plan")}
          </DialogTitle>
          <DialogDescription>
            {t(
              'components.itsaplanConnectDialog.description',
              "Use your It's a Plan URL and an API key to browse issues."
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void handleConnect()
          }}
        >
          <div className="flex flex-col gap-3">
            <div className="space-y-2">
              <Label htmlFor={appUrlId} variant="settings">
                {t('components.itsaplanConnectDialog.appUrl', 'App URL')}
              </Label>
              <Input
                id={appUrlId}
                autoFocus
                placeholder={t(
                  'components.itsaplanConnectDialog.appUrlPlaceholder',
                  'https://plan.example.com'
                )}
                value={appUrl}
                onChange={(event) => {
                  setAppUrl(event.target.value)
                  // A new App URL invalidates the previous detection and any manual API URL.
                  setApiUrl('')
                  setApiUrlEdited(false)
                  cancelDetection()
                  clearErrorOnEdit()
                }}
                onBlur={() => void handleAppUrlBlur()}
                disabled={state === 'connecting'}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={apiKeyId} variant="settings">
                {t('components.itsaplanConnectDialog.apiKey', 'API key')}
              </Label>
              <Input
                id={apiKeyId}
                type="password"
                autoComplete="off"
                placeholder={t('components.itsaplanConnectDialog.apiKeyPlaceholder', 'API key')}
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value)
                  clearErrorOnEdit()
                }}
                disabled={state === 'connecting'}
                aria-describedby={state === 'error' ? errorId : undefined}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={apiUrlId} variant="settings">
                {t('components.itsaplanConnectDialog.apiUrl', 'API URL')}
              </Label>
              <Input
                id={apiUrlId}
                placeholder={
                  detecting
                    ? t('components.itsaplanConnectDialog.detecting', 'Detecting…')
                    : t(
                        'components.itsaplanConnectDialog.apiUrlPlaceholder',
                        'https://api.plan.example.com'
                      )
                }
                value={apiUrl}
                onChange={(event) => {
                  setApiUrl(event.target.value)
                  setApiUrlEdited(true)
                  cancelDetection()
                  clearErrorOnEdit()
                }}
                disabled={state === 'connecting'}
              />
            </div>
            {sendsKeyUnencrypted(apiUrl.trim() || appUrl) ? (
              <p
                role="status"
                className="flex items-start gap-1.5 text-xs text-status-warning-text"
              >
                <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                {t(
                  'components.itsaplanConnectDialog.unencryptedWarning',
                  'This address uses http://, so your API key is sent without encryption. Use https:// if you can.'
                )}
              </p>
            ) : null}
            {state === 'error' && error ? (
              <p id={errorId} role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              {t(
                'components.itsaplanConnectDialog.guide',
                "Create an API key in It's a Plan under /account/api-keys."
              )}
            </p>
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
              <Lock className="size-3 shrink-0" />
              {host?.remote
                ? t(
                    'components.itsaplanConnectDialog.hostKeyStorage',
                    'This key is stored on {{host}}.',
                    {
                      host: host.label
                    }
                  )
                : t(
                    'components.itsaplanConnectDialog.storage',
                    "The API key is saved on the Orca runtime that connects to It's a Plan, encrypted when that runtime supports it."
                  )}
            </p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={state === 'connecting'}
            >
              {t('components.itsaplanConnectDialog.cancel', 'Cancel')}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {state === 'connecting' ? (
                <>
                  <LoaderCircle className="size-4 animate-spin" />
                  {t('components.itsaplanConnectDialog.verifying', 'Verifying…')}
                </>
              ) : (
                t('components.itsaplanConnectDialog.connect', 'Connect')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
