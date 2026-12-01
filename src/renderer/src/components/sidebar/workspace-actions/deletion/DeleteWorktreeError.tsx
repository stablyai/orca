import { DialogDisclosure, DialogError } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'

export function DeleteWorktreeError({
  message,
  canForceDelete
}: {
  message: string
  canForceDelete: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const summary = canForceDelete
    ? t(
        'worktree.delete.forceExplanation',
        "Git couldn't delete it because it has uncommitted changes."
      )
    : t('worktree.delete.genericFailure', "Couldn't delete workspace.")
  return (
    <div className="min-w-0 space-y-1.5">
      <DialogError title={summary}>
        <span className="block min-w-0 truncate">{summary}</span>
      </DialogError>
      <DialogDisclosure
        label={t('worktree.delete.showDetails', 'Show details')}
        variant="code"
        status="muted"
      >
        <p className="whitespace-pre-wrap break-all">{message}</p>
      </DialogDisclosure>
    </div>
  )
}
