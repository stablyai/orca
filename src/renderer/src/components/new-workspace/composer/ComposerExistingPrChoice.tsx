import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { ComposerExistingPr } from './use-composer-existing-pr'

export function ComposerExistingPrChoice({ choice }: { choice: ComposerExistingPr }) {
  const t = useTranslate()
  if (!choice.visible) {
    return null
  }
  return (
    <div className="space-y-2" data-existing-pr-workspace>
      <p className="text-xs text-muted-foreground">
        {choice.candidates.length > 0
          ? t('workspace.existingPr.found', 'This pull request already has a workspace.')
          : t(
              'workspace.existingPr.unavailable',
              'This workspace is no longer available. Choose another workspace or create a new one.'
            )}
      </p>
      {choice.opening ? (
        <>
          {choice.candidates.length === 1 && choice.selected ? (
            <div className="min-w-0 text-xs">
              <p className="truncate font-medium">{choice.selected.displayName}</p>
              <p className="truncate font-mono text-2xs text-muted-foreground">
                {choice.selected.branch.replace(/^refs\/heads\//, '')} · {choice.selected.path}
              </p>
            </div>
          ) : (
            <Select value={choice.selected?.id ?? ''} onValueChange={choice.select}>
              <SelectTrigger
                data-existing-pr-picker
                className="w-full"
                aria-label={t('workspace.existingPr.choose', 'Choose existing workspace')}
              >
                <SelectValue
                  placeholder={t('workspace.existingPr.choose', 'Choose existing workspace')}
                />
              </SelectTrigger>
              <SelectContent>
                {choice.candidates.map((workspace) => (
                  <SelectItem key={workspace.id} value={workspace.id}>
                    <span className="min-w-0">
                      <span className="block truncate">{workspace.displayName}</span>
                      <span className="block truncate font-mono text-2xs text-muted-foreground">
                        {workspace.branch.replace(/^refs\/heads\//, '')} · {workspace.path}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Button size="xs" variant="link" onClick={() => choice.select('new')}>
            {t('auto.components.TaskPage.b6329379ca', 'Start new workspace')}
          </Button>
        </>
      ) : (
        <Button
          size="xs"
          variant="link"
          onClick={() =>
            choice.select(choice.candidates.length === 1 ? choice.candidates[0].id : '')
          }
        >
          {t('workspace.existingPr.openInstead', 'Open existing workspace instead')}
        </Button>
      )}
    </div>
  )
}
