import { useTranslate } from '@/i18n/use-translate'

/** What the picked checkout puts in the worktree. */
export function CheckoutContentsCue({
  contents
}: {
  contents: 'folders' | 'wholeProject' | 'unchosen'
}): React.JSX.Element {
  const t = useTranslate()
  const text = {
    folders: t(
      'sparsePreset.contentsCue',
      'Only these folders, plus files in the folders above them, will be in the worktree.'
    ),
    wholeProject: t(
      'components.workspace.creation.timeout.wholeProject',
      'Includes the whole project. The same time limit applies.'
    ),
    unchosen: t('components.workspace.creation.timeout.unchosen', 'Choose what to include.')
  }
  return (
    <p aria-live="polite" className="text-xs text-muted-foreground">
      {text[contents]}
    </p>
  )
}
