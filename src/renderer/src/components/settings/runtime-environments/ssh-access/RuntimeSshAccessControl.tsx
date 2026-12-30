import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { Loader2 } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { HostCombobox } from '../../../host-picker/HostCombobox'

const DEFAULT_REMOTE_PORT = '6768'

type RuntimeSshAccessControlProps = {
  api: Pick<ManagedOrcadPreloadApi, 'linkSshAccess' | 'unlinkSshAccess'>
  environment: PublicKnownRuntimeEnvironment
  targets: SshTarget[]
  onChanged: () => void
  onDirtyChange?: (dirty: boolean) => void
  /** Rendered before the submit button, e.g. a dialog's Cancel. */
  footerStart?: React.ReactNode
}

/** Reaches an already-paired server through an SSH tunnel instead of its network address. */
export function RuntimeSshAccessControl({
  api,
  environment,
  targets,
  onChanged,
  onDirtyChange,
  footerStart
}: RuntimeSshAccessControlProps): React.JSX.Element {
  const t = useTranslate()
  const [targetId, setTargetId] = useState(targets.length === 1 ? (targets[0]?.id ?? '') : '')
  // The preselection at mount: a target list that loads later must not redefine what counts as an edit.
  const [initialTargetId] = useState(targetId)
  const [remotePort, setRemotePort] = useState(DEFAULT_REMOTE_PORT)
  const [busy, setBusy] = useState(false)
  const port = Number(remotePort)
  const validPort = Number.isInteger(port) && port >= 1 && port <= 65535
  const [attempted, setAttempted] = useSubmitAttempt()
  const portError = useFieldError(
    attempted && !validPort && t('forms.port', 'Enter a port from 1 to 65535.')
  )
  const targetFieldId = useId()
  const portFieldId = useId()
  const linked = environment.sshAccess
  const pending = environment.pendingSshAccessOperation
  const setTarget = (nextTargetId: string): void => {
    setTargetId(nextTargetId)
    onDirtyChange?.(
      !linked && (nextTargetId !== initialTargetId || remotePort !== DEFAULT_REMOTE_PORT)
    )
  }
  const setPort = (nextRemotePort: string): void => {
    setRemotePort(nextRemotePort)
    onDirtyChange?.(
      !linked && (targetId !== initialTargetId || nextRemotePort !== DEFAULT_REMOTE_PORT)
    )
  }

  const run = async (call: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await call()
      onChanged()
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  if (pending) {
    // Reuse the recorded operation ID; fresh IDs cannot resume/cancel unfinished links and can trap server removal (#27765).
    const requestId = pending.requestId
    const retry = (): Promise<unknown> =>
      pending.operation === 'link'
        ? api.linkSshAccess({
            selector: environment.id,
            requestId,
            sshTargetId: pending.sshTargetId,
            remotePort: pending.remotePort
          })
        : api.unlinkSshAccess({ selector: environment.id, requestId })
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          {pending.operation === 'link'
            ? t(
                'auto.components.settings.managedServers.access.pendingLink',
                'Connecting through SSH didn’t finish.'
              )
            : t(
                'auto.components.settings.managedServers.access.pendingUnlink',
                'Stopping SSH access didn’t finish.'
              )}
        </p>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {pending.operation === 'link' ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void run(() => api.unlinkSshAccess({ selector: environment.id, requestId }))
              }
            >
              {t('auto.components.settings.managedServers.access.cancelLink', 'Cancel')}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void run(retry)}
          >
            {t('auto.components.settings.managedServers.access.retry', 'Retry')}
          </Button>
        </div>
      </div>
    )
  }

  const submit = (): Promise<void> => {
    const requestId = createBrowserUuid()
    return run(() =>
      linked
        ? api.unlinkSshAccess({ selector: environment.id, requestId })
        : api.linkSshAccess({
            selector: environment.id,
            requestId,
            sshTargetId: targetId,
            remotePort: Number(remotePort)
          })
    )
  }

  if (linked) {
    const linkedTarget = targets.find((target) => target.id === linked.sshTargetId)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">
          {t(
            'auto.components.settings.managedServers.access.linkedRoute',
            'Reached through {{host}}, server port {{port}}.',
            {
              host: linkedTarget?.label ?? linked.sshTargetId,
              port: linked.remotePort
            }
          )}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void submit()}
        >
          {busy ? <Loader2 className="animate-spin" /> : null}
          {t('auto.components.settings.managedServers.access.unlink', 'Stop using SSH')}
        </Button>
      </div>
    )
  }
  const valid = targetId !== '' && validPort
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        setAttempted(true)
        if (!busy && valid) {
          void submit()
        }
      }}
    >
      <div className="space-y-2">
        <Label htmlFor={targetFieldId}>
          {t('auto.components.settings.managedServers.deploy.host', 'SSH host')}
        </Label>
        <HostCombobox
          id={targetFieldId}
          options={targets}
          value={targetId}
          onChange={setTarget}
          placeholder={t(
            'auto.components.settings.managedServers.access.chooseHost',
            'Choose a host'
          )}
        />
      </div>
      <div className="w-32 space-y-2">
        <Label htmlFor={portFieldId}>
          {t('auto.components.settings.managedServers.access.port', 'Server port')}
        </Label>
        <Input
          id={portFieldId}
          {...portError.props}
          value={remotePort}
          inputMode="numeric"
          onChange={(event) => setPort(event.target.value)}
        />
        {portError.hint}
      </div>
      <div className="flex justify-end gap-2">
        {footerStart}
        <Button type="submit" size="sm" disabled={busy || !targetId}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          {busy
            ? t('auto.components.settings.managedServers.access.linking', 'Connecting…')
            : t('auto.components.settings.managedServers.access.connect', 'Connect')}
        </Button>
      </div>
    </form>
  )
}
