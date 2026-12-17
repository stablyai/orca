import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { SshContainerSummary } from '../../../../../../shared/remote-runtime/ssh/ssh-container-types'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'

export function SshContainerDialog({
  target,
  onClose
}: {
  target: SshTarget
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [rows, setRows] = useState<SshContainerSummary[]>([])
  const [selection, select] = useState('')
  const [user, setUser] = useState('')
  const [path, setPath] = useState('')
  const [install, setInstall] = useState(false)
  const [refresh, reload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [stage, setStage] = useState('')
  const [error, setError] = useState('')
  const selected = rows.find((row) => row.runtime + row.id === selection)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    select('')
    setRows([])
    void window.api.ssh.listContainers!({ targetId: target.id })
      .then((result) => {
        if (active) {
          setRows(result)
        }
      })
      .catch((err) => {
        if (active) {
          setError(extractIpcErrorMessage(err, 'Cannot list containers.'))
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [target.id, refresh])

  async function connect(): Promise<void> {
    if (!selected || stage || !path.startsWith('/')) {
      return
    }
    setError('')
    setStage(t('auto.components.sshContainer.starting', 'Starting container service…'))
    try {
      const { pairingCode, kind } = await window.api.ssh.attachContainer!({
        targetId: target.id,
        id: selected.id,
        runtime: selected.runtime,
        path,
        user: user.trim(),
        install
      })
      setStage(t('auto.components.sshContainer.pair', 'Pairing…'))
      const api = window.api.runtimeEnvironments
      const result = await api.verifyAndAddFromPairingCode({
        name: [target.label, selected.runtime, selected.name, user.trim()]
          .filter(Boolean)
          .join(' · '),
        pairingCode,
        allowLoopback: true
      })
      if (!result.ok) {
        setError(
          t(
            'auto.components.sshContainer.failed',
            'Pairing failed. Check the server version and SSH connection.'
          )
        )
        return
      }
      const store = useAppStore.getState()
      store.setRuntimeEnvironments(await api.list())
      await store.readRuntimeHostStatusSnapshots()
      const repo = await store.addRepoPath(path, kind, {
        runtimeEnvironmentId: result.environment.id
      })
      if (!repo) {
        setError(
          t('auto.components.sshContainer.folder', 'Connected, but the project could not be added.')
        )
        return
      }
      toast.success(t('auto.components.sshContainer.done', 'Container project added'))
      onClose()
    } catch (err) {
      setError(extractIpcErrorMessage(err, 'Container connection failed.'))
    } finally {
      setStage('')
    }
  }

  const choose = t('auto.components.sshContainer.choose', 'Select a container')
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !stage) {
          onClose()
        }
      }}
    >
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.sshContainer.title', 'Connect to remote container…')}
          </DialogTitle>
          <DialogDescription>{target.label}</DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 items-center gap-2">
          <Select
            value={selection}
            onValueChange={select}
            disabled={loading || !rows.length || !!stage}
          >
            <SelectTrigger aria-label={choose} className="min-w-0 flex-1">
              <SelectValue
                placeholder={
                  loading
                    ? t('auto.components.sshContainer.loading', 'Loading containers…')
                    : rows.length || error
                      ? choose
                      : t('auto.components.sshContainer.empty', 'No running containers')
                }
              />
            </SelectTrigger>
            <SelectContent>
              {rows.map((row) => (
                <SelectItem key={row.runtime + row.id} value={row.runtime + row.id}>
                  {row.name} · {row.runtime} · {row.image}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('auto.components.sshContainer.refresh', 'Refresh')}
            disabled={loading || !!stage}
            onClick={() => reload(refresh + 1)}
          >
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
        </div>
        {selected && (
          <p className="text-xs text-muted-foreground">
            {selected.id.slice(0, 12)} · {selected.status}
          </p>
        )}
        <label className="grid gap-2 text-sm">
          {t('auto.components.sshContainer.path', 'Working directory')}
          <Input
            variant="code"
            value={path}
            placeholder={t('auto.components.sshContainer.example', '/workspace')}
            disabled={!!stage}
            onChange={(e) => setPath(e.target.value)}
          />
        </label>
        <label className="grid gap-2 text-sm">
          {t('auto.components.sshContainer.user', 'User (optional)')}
          <Input value={user} disabled={!!stage} onChange={(e) => setUser(e.target.value)} />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={install}
            disabled={!!stage}
            onCheckedChange={(v) => setInstall(v === true)}
          />
          {t(
            'auto.components.sshContainer.install',
            'Download and install Orca Server from GitHub in this container if missing'
          )}
        </label>
        {error && (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={!!stage} onClick={onClose}>
            {t('auto.components.sshContainer.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={!!stage || !selected || !path.startsWith('/')}
            onClick={() => void connect()}
          >
            {stage && <Loader2 className="animate-spin" />}
            {stage || t('auto.components.sshContainer.connect', 'Connect')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
