// A person picked in the Share dialog's Add field: a chip in the field until Share saves them.
import { Mail, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { TeamShareSuggestion } from './bot-team-share-people'

export function stagedName(suggestion: TeamShareSuggestion): string {
  return suggestion.email
}

export function TeamShareStagedChip({
  suggestion,
  disabled,
  onRemove
}: {
  suggestion: TeamShareSuggestion
  disabled: boolean
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const name = stagedName(suggestion)
  return (
    <Badge variant="promptPill">
      <Mail className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate text-[13px] font-normal">{name}</span>
      <Button
        variant="ghost"
        size="icon-xs"
        className="size-5"
        disabled={disabled}
        aria-label={t('bots.teamShare.removePerson', 'Remove {{name}}', { name })}
        // Keep focus in the field, so typing goes on after a removal.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onRemove}
      >
        <X className="size-3" />
      </Button>
    </Badge>
  )
}
