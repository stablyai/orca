import { useTranslate } from '@/i18n/use-translate'

/** What the picked checkout puts in the worktree. */
export function CheckoutContentsCue({
  wholeProject = false
}: {
  wholeProject?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p aria-live="polite" className="text-xs text-muted-foreground">
      {wholeProject
        ? t(
            'components.workspace.creation.timeout.wholeProject',
            'Includes the whole project. The same time limit applies.'
          )
        : t(
            'sparsePreset.contentsCue',
            'Only these folders, plus files in the folders above them, will be in the worktree.'
          )}
    </p>
  )
}
