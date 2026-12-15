import { useState } from 'react'
import { toast } from 'sonner'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError, DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '@/store'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import { isRecord } from '../../../../../shared/validation/is-record'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { useRepoRelocation, canRelocateRepo } from './repo-relocation'

export default function RepoRelocationDialog({
  repo,
  path
}: {
  repo: Repo
  path: string
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [trusted, setTrusted] = useState(false)
  const [mismatch, setMismatch] = useState(false)
  const [resumePath, setResumePath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const close = () => useRepoRelocation.setState(null, true)

  async function submit(): Promise<void> {
    if (busy || (mismatch && !trusted)) {
      return
    }
    const current = useAppStore.getState().repos.find((row) => isSameRepoRow(row, repo))
    if (
      !current ||
      !canRelocateRepo(current) ||
      (current.path !== repo.path && current.path !== resumePath)
    ) {
      close()
      toast.error(t('repoLocation.stale', 'The project changed. Select the folder again.'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await callRuntimeRpc<{ repo: Repo }>({ kind: 'local' }, 'repo.relocate', {
        repo: `id:${repo.id}`,
        path: resumePath ?? path,
        ...(mismatch ? { force: true } : {})
      })
      close()
      toast.success(t('repoLocation.saved', 'Project location confirmed'), {
        description: result.repo.path
      })
    } catch (cause) {
      setBusy(false)
      if (cause instanceof RuntimeRpcCallError && cause.code === 'repo_relocation_incomplete') {
        const data = cause.response.error.data
        if (isRecord(data) && data.repoId === repo.id && typeof data.path === 'string') {
          setMismatch(false)
          if (resumePath) {
            setError(
              t(
                'repoLocation.retryFailed',
                'Migration is still incomplete. You can try again later from Project Settings by selecting this folder.'
              )
            )
          }
          setResumePath(data.path)
          return
        }
      }
      if (
        !resumePath &&
        !mismatch &&
        cause instanceof RuntimeRpcCallError &&
        cause.code === 'repo_identity_mismatch'
      ) {
        setTrusted(false)
        setMismatch(true)
      } else {
        setMismatch(false)
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          close()
        }
      }}
    >
      <DialogContent size="confirm" surface="security" initialFocus="cancel" busy={busy} scrollable>
        <DialogHeader>
          <DialogTitle>
            {resumePath
              ? t('repoLocation.incomplete', 'Finish updating the project')
              : mismatch
                ? t('repoLocation.mismatch', 'Check the repository before relinking')
                : t('repoLocation.confirm', 'Change the location of {{name}}?', {
                    name: repo.displayName
                  })}
          </DialogTitle>
          <DialogDescription>
            {resumePath
              ? t(
                  'repoLocation.resume',
                  'Orca saved the folder below. Retry to finish migrating chats or history.'
                )
              : t(
                  'repoLocation.explain',
                  'Orca will link your chats and tabs to the selected folder. Active terminals may close and agents may pause. No project files will move.'
                )}
          </DialogDescription>
        </DialogHeader>
        {resumePath ? (
          <p className="font-mono text-xs wrap-anywhere" dir="auto">
            {resumePath}
          </p>
        ) : (
          <dl className="space-y-2 text-xs">
            {[
              [t('repoLocation.current', 'Current folder'), repo.path],
              [t('repoLocation.selected', 'Selected folder'), path]
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-mono wrap-anywhere" dir="auto">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {mismatch ? (
          <div className="space-y-3">
            <DialogWarning role="alert">
              {t(
                'repoLocation.warning',
                'Orca could not confirm that this is the same Git repository. Check the remote and commit history before continuing.'
              )}
            </DialogWarning>
            <Label variant="dialog">
              <Checkbox checked={trusted} onCheckedChange={(value) => setTrusted(value === true)} />
              {t('repoLocation.trust', 'I trust this folder and want to use it for this project.')}
            </Label>
          </div>
        ) : null}
        {error ? <DialogError className="wrap-anywhere">{error}</DialogError> : null}
        <DialogFooter>
          <DialogCancel />
          <Button
            key={resumePath ?? String(mismatch)}
            size="sm"
            variant={mismatch ? 'destructive' : 'default'}
            disabled={busy || (mismatch && !trusted)}
            onClick={() => void submit()}
          >
            {busy
              ? t('repoLocation.busy', 'Relinking…')
              : resumePath
                ? t('repoLocation.retry', 'Retry migration')
                : mismatch
                  ? t('repoLocation.force', 'Relink anyway')
                  : t('repoLocation.link', 'Relink project')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
