import type {
  SshConnectionState,
  SshTarget
} from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { DropdownMenuItem, DropdownMenuSeparator } from '../../../ui/dropdown-menu'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../../ui/dialog'
import { sshHostServerStatusLine } from '@/ssh/ssh-host-server-status-copy'
import {
  hasSshHostSourceChanged,
  SshHostKeepServerVersionDialog
} from './SshHostKeepServerVersionDialog'
import { SshHostDeltaMoveDialog } from './SshHostDeltaMoveDialog'
import { SshHostNodeMirrorAction } from '../../../ssh-host-recovery/SshHostNodeMirrorAction'
import { OpenPlainSshTerminalButton } from '../../../plain-ssh-terminal/OpenPlainSshTerminalButton'
import {
  canMoveSshHostAnyway,
  SshHostMoveAnywayDialog
} from '../../../ssh-host-recovery/SshHostMoveAnywayAction'
import { canRestartSshHostServer, SshHostRestartServerDialog } from './SshHostRestartServerAction'
import { canRecoverSshHostServer, SshHostRecoverServerDialog } from './SshHostRecoverServerAction'
import { Button } from '../../../ui/button'
import { isConnectingSshStatus } from '../../../../ssh/ssh-connection-recoverability'
import { getManagedOrcadApi } from '../../../../runtime/hosts/installation/managed-orcad-api-availability'

export type SshTargetServerDialog =
  | 'details'
  | 'delta-move'
  | 'keep-server'
  | 'restart'
  | 'recover'
  | 'move-anyway'

export function SshTargetServerStatusLine({
  target,
  state,
  onOpenDialog
}: {
  target: SshTarget
  state: SshConnectionState | undefined
  onOpenDialog?: (dialog: SshTargetServerDialog) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const line = sshHostServerStatusLine(target, state, t)
  if (!line) {
    return null
  }
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-2">
      {line.hint ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer hover:text-foreground">{line.text}</summary>
          <p className="mt-1">{line.hint}</p>
        </details>
      ) : (
        <p
          className={cn(
            'text-xs',
            line.tone === 'muted' && 'text-muted-foreground',
            line.tone === 'warning' && 'text-status-warning-text',
            line.tone === 'destructive' && 'text-destructive'
          )}
        >
          {line.text}
        </p>
      )}
      {/* Keep failure recovery inline rather than buried in the menu. */}
      <SshHostNodeMirrorAction targetId={target.id} status={state?.managedServer} />
      {onOpenDialog && canMoveSshHostAnyway(state?.managedServer) ? (
        <Button
          type="button"
          size="xs"
          variant="default"
          // A connect in flight may clear the refusal; a click would start a second one.
          disabled={state ? isConnectingSshStatus(state.status) : false}
          onClick={() => onOpenDialog('move-anyway')}
        >
          {t('auto.components.settings.moveAnyway.action', 'Move anyway…')}
        </Button>
      ) : null}
      <OpenPlainSshTerminalButton
        targetId={target.id}
        targetLabel={target.label}
        status={state?.managedServer}
      />
      {onOpenDialog && canRecoverSshHostServer(state?.managedServer) ? (
        <Button type="button" size="xs" variant="outline" onClick={() => onOpenDialog('recover')}>
          {t('auto.components.settings.recoverServer.action', 'Recover server…')}
        </Button>
      ) : null}
    </div>
  )
}

export function SshTargetServerMenuItems({
  target,
  state,
  onOpenDialog
}: {
  target: SshTarget
  state: SshConnectionState | undefined
  onOpenDialog: (dialog: SshTargetServerDialog) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const status = state?.managedServer
  const hasDetail = Boolean(sshHostServerStatusLine(target, state, t)?.detail)
  const sourceChanged = hasSshHostSourceChanged(target)
  const canRestart = canRestartSshHostServer(status)
  const canRecover = canRecoverSshHostServer(status)
  const canMoveAnyway = canMoveSshHostAnyway(status)
  if (!hasDetail && !sourceChanged && !canRestart && !canRecover && !canMoveAnyway) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      {sourceChanged ? (
        <>
          <DropdownMenuItem onSelect={() => onOpenDialog('delta-move')}>
            {t('auto.components.settings.deltaMove.action', 'Move the new projects…')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onOpenDialog('keep-server')}>
            {t('auto.components.settings.keepServer.action', 'Keep the server’s version…')}
          </DropdownMenuItem>
        </>
      ) : null}
      {canRestart ? (
        <DropdownMenuItem onSelect={() => onOpenDialog('restart')}>
          {t('auto.components.settings.restartServer.action', 'Restart Orca’s server…')}
        </DropdownMenuItem>
      ) : null}
      {canRecover ? (
        <DropdownMenuItem onSelect={() => onOpenDialog('recover')}>
          {t('auto.components.settings.recoverServer.action', 'Recover server…')}
        </DropdownMenuItem>
      ) : null}
      {canMoveAnyway ? (
        <DropdownMenuItem onSelect={() => onOpenDialog('move-anyway')}>
          {t('auto.components.settings.moveAnyway.action', 'Move anyway…')}
        </DropdownMenuItem>
      ) : null}
      {hasDetail ? (
        <DropdownMenuItem onSelect={() => onOpenDialog('details')}>
          {t('auto.components.settings.sshHostServer.failureDetails', 'Details')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}

/** Lives outside the row menu so a dialog outlasts the menu that opened it. */
export function SshTargetServerDialogs({
  target,
  state,
  dialog,
  onDialogChange,
  onChanged
}: {
  target: SshTarget
  state: SshConnectionState | undefined
  dialog: SshTargetServerDialog | null
  onDialogChange: (dialog: SshTargetServerDialog | null) => void
  onChanged: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const api = getManagedOrcadApi()
  const status = state?.managedServer
  const detail = sshHostServerStatusLine(target, state, t)?.detail
  const openChange =
    (which: SshTargetServerDialog) =>
    (open: boolean): void =>
      onDialogChange(open ? which : null)
  return (
    <>
      {api ? (
        <SshHostDeltaMoveDialog
          api={api}
          target={dialog === 'delta-move' ? target : null}
          onClose={() => onDialogChange(null)}
          onFinished={onChanged}
        />
      ) : null}
      <SshHostKeepServerVersionDialog
        target={target}
        open={dialog === 'keep-server'}
        onOpenChange={openChange('keep-server')}
        onChanged={onChanged}
      />
      <SshHostRestartServerDialog
        status={status}
        open={dialog === 'restart'}
        onOpenChange={openChange('restart')}
        onChanged={onChanged}
      />
      <SshHostRecoverServerDialog
        status={status}
        open={dialog === 'recover'}
        onOpenChange={openChange('recover')}
        onChanged={onChanged}
      />
      <SshHostMoveAnywayDialog
        target={target}
        status={status}
        open={dialog === 'move-anyway'}
        onOpenChange={openChange('move-anyway')}
        onChanged={onChanged}
      />
      <Dialog open={dialog === 'details' && Boolean(detail)} onOpenChange={openChange('details')}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {t('auto.components.settings.sshHostServer.failureDetails', 'Details')}
            </DialogTitle>
          </DialogHeader>
          <pre className="scrollbar-sleek max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background px-3 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
            {detail}
          </pre>
        </DialogContent>
      </Dialog>
    </>
  )
}
