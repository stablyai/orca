import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { managedServerOutcomeLabel } from './managed-server-copy'
import { HostCombobox } from '../../../host-picker/HostCombobox'
import { appStoreActions } from '@/store/actions'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

type RuntimeInstallServerDialogProps = {
  open: boolean
  api: ManagedOrcadPreloadApi
  emptyTargets: SshTarget[]
  loadFailed: boolean
  onOpenChange: (open: boolean) => void
  onDeployed: () => Promise<void> | void
}

export function RuntimeInstallServerDialog({
  open,
  api,
  emptyTargets,
  loadFailed,
  onOpenChange,
  onDeployed
}: RuntimeInstallServerDialogProps): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const [name, setName] = useState('')
  const [targetId, setTargetId] = useState('')
  const [deploying, setDeploying] = useState(false)
  const openRef = useRef(open)
  // Scope completion resets to the opening session so background installs cannot clear reopened forms.
  const sessionRef = useRef(0)
  useEffect(() => {
    openRef.current = open
    if (open) {
      sessionRef.current += 1
    }
  }, [open])
  const hostFieldId = useId()
  const nameFieldId = useId()
  const targetLabel = emptyTargets.find((target) => target.id === targetId)?.label ?? ''
  const serverName = name.trim() || targetLabel
  const canSubmit = !deploying && targetId !== '' && serverName !== ''

  const deploy = async (): Promise<void> => {
    const session = sessionRef.current
    setDeploying(true)
    try {
      const result = await api.deploy({ name: serverName, sshTargetId: targetId })
      if (result.outcome === 'deferred') {
        toast.message(managedServerOutcomeLabel(result))
      } else {
        toast.success(
          t('auto.components.settings.serverList.setUpDone', 'Orca is set up on {{name}}.', {
            name: result.environment.name
          })
        )
        const sameSession = session === sessionRef.current
        if (mountedRef.current && (!openRef.current || sameSession)) {
          setName('')
          setTargetId('')
          if (openRef.current) {
            onOpenChange(false)
          }
        }
      }
      await onDeployed()
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? String(error))
    } finally {
      if (mountedRef.current) {
        setDeploying(false)
      }
    }
  }

  const handleOpenChange = (next: boolean): void => {
    if (!next && deploying) {
      toast.message(
        t(
          'auto.components.settings.serverList.settingUpInBackground',
          'Setting up Orca on {{name}} in the background. It appears in the list when it’s ready.',
          { name: serverName }
        )
      )
    }
    onOpenChange(next)
  }

  return (
    // Allow closing long SSH installs because deployment continues in the background.
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            if (canSubmit) {
              void deploy()
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {t(
                'auto.components.settings.serverList.setUpOnSshHost',
                'Set up Orca on an SSH host'
              )}
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2">
                <p>
                  {t(
                    'auto.components.settings.managedServers.description',
                    'Orca installs itself on an empty SSH host and keeps itself up to date.'
                  )}
                </p>
                {}
                <p>
                  {t(
                    'auto.components.settings.managedServers.reassurance',
                    'Runs on each host, reached over your own SSH connection. Your code and files stay where they are. Only Orca’s list of projects, tabs and terminals moves to the host.'
                  )}
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={hostFieldId}>
              {t('auto.components.settings.managedServers.deploy.host', 'SSH host')}
            </Label>
            <HostCombobox
              id={hostFieldId}
              options={emptyTargets}
              value={targetId}
              onChange={setTargetId}
              placeholder={t(
                'auto.components.settings.serverList.installHostPlaceholder',
                'Choose an SSH host without Orca'
              )}
            />
            <p className="text-xs text-muted-foreground">
              {emptyTargets.length === 0
                ? t(
                    'auto.components.settings.serverList.installNoHosts',
                    'No SSH hosts without an Orca server.'
                  )
                : t(
                    'auto.components.settings.serverList.installHostHelp',
                    'Only hosts without an Orca server.'
                  )}{' '}
              <button
                type="button"
                className="cursor-pointer text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  onOpenChange(false)
                  openSettingsTarget({ pane: 'ssh', repoId: null })
                }}
              >
                {t('auto.components.settings.serverList.addSshHost', 'Add an SSH host')}
              </button>
            </p>
            {loadFailed ? (
              <p className="text-xs text-destructive">
                {t(
                  'auto.components.settings.managedServers.loadFailed',
                  'Orca couldn’t load SSH hosts and unfinished moves. Reopen Settings to try again.'
                )}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor={nameFieldId}>
              {t('auto.components.settings.managedServers.deploy.name', 'Server name')}{' '}
              <span className="font-normal text-muted-foreground">
                {t('auto.components.settings.RuntimeHostAccessForm.optional', '(optional)')}
              </span>
            </Label>
            <Input
              id={nameFieldId}
              value={name}
              placeholder={
                targetLabel ||
                t(
                  'auto.components.settings.serverList.installNamePlaceholder',
                  'Same as the SSH host'
                )
              }
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
              {deploying
                ? t('auto.components.settings.serverList.close', 'Close')
                : t('auto.components.settings.serverList.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!canSubmit}>
              {deploying ? <LoadingSpinner className="size-3.5" /> : null}
              {deploying
                ? t(
                    'auto.components.settings.sshHostServer.deploying',
                    'Setting up Orca on {{host}}…',
                    {
                      host: targetLabel
                    }
                  )
                : t('auto.components.settings.serverList.setUp', 'Set up')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
