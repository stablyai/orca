import {
  taskProviderErrorMessage,
  taskProviderErrorText
} from '@/lib/work-items/task-provider-error-copy'
import { useId, useMemo, useState } from 'react'
import { ExternalLink, LoaderCircle, Lock } from 'lucide-react'
import type { LinearWorkspace } from '../../../../../shared/linear/workspace-types'
import {
  buildLinearPersonalApiKeySettingsUrl,
  buildLinearWorkspaceApiSettingsUrl
} from '../../../../../shared/linear/links'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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
import { cn } from '@/lib/class-names'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  createLinearApiKeyDialogState,
  resolveLinearApiKeyDialogState
} from './linear-api-key-dialog-state'
import { useTranslate } from '@/i18n/use-translate'
import { hostNameLine } from '@/components/settings/host-scope/SettingsHostBadge'
import { useKeyServerName } from './integration-card-connection'
import type { LinearConnectResult } from '../../../../../shared/rpc-contract/linear/linear-rpc-results'
import { appStoreActions } from '@/store/actions'

/** An explicitly picked host that takes the key, in place of the default host. */
export type LinearApiKeyDialogHost = {
  label: string
  remote: boolean
  connect: (apiKey: string) => Promise<LinearConnectResult>
}

/** Names the server that keeps a key; undefined for this computer. */
export function useLinearKeyServerLine(host?: LinearApiKeyDialogHost): React.ReactNode {
  const t = useTranslate()
  const serverName = useKeyServerName(host)
  return serverName
    ? hostNameLine(
        (name) => t('taskProviders.linear.hostKeyStorage', 'This key is stored on {{host}}', name),
        serverName
      )
    : undefined
}

type LinearApiKeyDialogProps = {
  host?: LinearApiKeyDialogHost
  open: boolean
  onOpenChange: (open: boolean) => void
  workspace?: LinearWorkspace | null
  title?: string
  description?: string
  connectLabel?: string
  onConnected?: () => void
  overlayClassName?: string
  contentClassName?: string
}

export function LinearApiKeyDialog({
  open,
  onOpenChange,
  workspace,
  title,
  description,
  connectLabel,
  onConnected,
  overlayClassName,
  contentClassName,
  host
}: LinearApiKeyDialogProps): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const connectLinear = appStoreActions.connectLinear
  const mountedRef = useMountedRef()
  const apiKeyInputId = useId()
  const apiKeyErrorId = useId()
  const [dialogState, setDialogState] = useState(createLinearApiKeyDialogState)

  // Why: connectLinear stores the key on the default scope host, so the copy names that host.
  const runtimeTarget = useMemo(() => defaultScopeHost(settings), [settings])
  const personalKeyUrl = buildLinearPersonalApiKeySettingsUrl(workspace?.organizationUrlKey)
  const workspaceApiUrl = buildLinearWorkspaceApiSettingsUrl(workspace?.organizationUrlKey)
  const submitLabel =
    connectLabel ??
    (workspace
      ? t('taskProviders.linear.updateAccess', 'Update access')
      : t('taskProviders.linear.connect', 'Connect'))
  const resolvedDialogState = resolveLinearApiKeyDialogState(dialogState, open)
  if (resolvedDialogState !== dialogState) {
    // Reset hidden drafts/errors before paint because parent closure can race a connect request.
    setDialogState(resolvedDialogState)
  }
  const { apiKeyDraft, connectState, connectError } = resolvedDialogState

  const handleOpenChange = (nextOpen: boolean): void => {
    if (connectState !== 'connecting') {
      onOpenChange(nextOpen)
    }
  }

  // Why: a stray backdrop click must not discard a typed API key. Escape / Cancel / × stay explicit.
  const isDraftDirty = (): boolean => apiKeyDraft !== ''
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(isDraftDirty)

  const handleConnect = async (): Promise<void> => {
    const apiKey = apiKeyDraft.trim()
    if (!apiKey && connectState !== 'connecting') {
      setDialogState((current) => ({
        ...current,
        connectState: 'error',
        connectError: t('forms.required', 'This field is required.')
      }))
      return
    }
    if (connectState === 'connecting') {
      return
    }
    setDialogState((current) => ({ ...current, connectState: 'connecting', connectError: null }))
    try {
      const result = await (host ? host.connect(apiKey) : connectLinear(apiKey))
      if (!mountedRef.current) {
        return
      }
      if (result.ok) {
        setDialogState(createLinearApiKeyDialogState())
        onOpenChange(false)
        onConnected?.()
        return
      }
      setDialogState((current) => ({
        ...current,
        connectState: 'error',
        connectError: taskProviderErrorMessage(result)
      }))
    } catch (error) {
      if (mountedRef.current) {
        setDialogState((current) => ({
          ...current,
          connectState: 'error',
          connectError:
            error instanceof Error
              ? taskProviderErrorText(error.message)
              : t('taskProviders.linear.connectionFailed', 'Connection failed')
        }))
      }
    }
  }

  const resolvedTitle =
    title ??
    (workspace
      ? t('taskProviders.linear.updateWorkspaceAccess', 'Update Linear access for {{workspace}}', {
          workspace: workspace.organizationName
        })
      : t('taskProviders.linear.addAccess', 'Add Linear access'))
  const resolvedDescription =
    description ??
    (workspace
      ? t(
          'taskProviders.linear.workspaceApiKeyHint',
          'Paste a Personal API key for {{workspace}}. If this workspace is already connected, Orca replaces its stored key.',
          { workspace: workspace.organizationName }
        )
      : t(
          'taskProviders.linear.apiKeyHint',
          'Paste a Personal API key for the Linear workspace you want Orca to use. If that workspace is already connected, Orca replaces its stored key.'
        ))
  const storageCopy =
    useLinearKeyServerLine(host) ??
    (!host && runtimeTarget.kind === 'environment'
      ? t(
          'taskProviders.linear.remoteKeyStorage',
          'This key is stored by the active remote runtime.'
        )
      : t(
          'taskProviders.linear.localKeyStorage',
          'Local runtime keys are stored on this device using Electron encrypted storage when available.'
        ))

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        scrollable
        overlayClassName={overlayClassName}
        className={cn('sm:max-w-lg', contentClassName)}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader className="gap-3">
          <DialogTitle className="leading-tight">{resolvedTitle}</DialogTitle>
          <DialogDescription>{resolvedDescription}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor={apiKeyInputId} className="text-xs">
              {t('auto.components.linear.api.key.dialog.7d498f653c', 'Personal API key')}
            </Label>
            <Input
              id={apiKeyInputId}
              autoFocus
              type="password"
              placeholder={t('auto.components.linear.api.key.dialog.edec49dfae', 'lin_api_...')}
              value={apiKeyDraft}
              onChange={(event) => {
                const nextDraft = event.target.value
                setDialogState((current) => ({
                  apiKeyDraft: nextDraft,
                  connectState: current.connectState === 'error' ? 'idle' : current.connectState,
                  connectError: current.connectState === 'error' ? null : current.connectError
                }))
              }}
              onKeyDown={(event) => {
                // Why: Enter on Cancel or the help links must run that control, not submit the key.
                if (event.key === 'Enter' && connectState !== 'connecting') {
                  event.preventDefault()
                  void handleConnect()
                }
              }}
              disabled={connectState === 'connecting'}
              aria-invalid={connectState === 'error'}
              aria-describedby={connectState === 'error' ? apiKeyErrorId : undefined}
            />
          </div>
          {connectState === 'error' && connectError ? (
            <p role="alert" id={apiKeyErrorId} className="text-xs text-destructive wrap-anywhere">
              {connectError}
            </p>
          ) : null}
          <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
            <p>
              {t(
                'auto.components.linear.api.key.dialog.af52a6227f',
                'Create a Personal API key from Account > Security & Access.'
              )}{' '}
              {!workspace
                ? t(
                    'auto.components.linear.api.key.dialog.c9889a09f8',
                    'Use Linear to choose the intended workspace before creating the key.'
                  )
                : null}
            </p>
            <p>
              {t(
                'auto.components.linear.api.key.dialog.d56d3629f4',
                'Prefer full access when Orca should show every team the account can access in that workspace. Restricted keys only expose permitted teams, and private teams require the key owner to have access.'
              )}
            </p>
            <p>
              {t(
                'auto.components.linear.api.key.dialog.e3100b36b9',
                'If member API keys are blocked, ask a workspace admin to allow them from workspace API settings.'
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                onClick={() => window.api.shell.openUrl(personalKeyUrl)}
              >
                <ExternalLink className="size-3" />
                {t('auto.components.linear.api.key.dialog.dc7ccb0f7c', 'Personal API keys')}
              </button>
              <span className="text-muted-foreground/60">|</span>
              <button
                type="button"
                className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                onClick={() => window.api.shell.openUrl(workspaceApiUrl)}
              >
                <ExternalLink className="size-3" />
                {t('auto.components.linear.api.key.dialog.e603ee9156', 'Workspace API settings')}
              </button>
            </div>
          </div>
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
            <Lock className="size-3 shrink-0 text-muted-foreground opacity-70 forced-colors:opacity-100" />
            {storageCopy}
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={connectState === 'connecting'}
          >
            {t('auto.components.linear.api.key.dialog.f8f704a019', 'Cancel')}
          </Button>
          <Button onClick={() => void handleConnect()} disabled={connectState === 'connecting'}>
            {connectState === 'connecting' ? (
              <>
                <LoaderCircle className="size-4 animate-spin" />
                {t('auto.components.linear.api.key.dialog.834a52c084', 'Verifying...')}
              </>
            ) : (
              submitLabel
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
