import { Loader2, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { SkillDeleteResult } from '../../../../../shared/skills/deletion/skill-delete-contract'
import { skillDeleteResultLines } from '../deletion/skill-delete-copy'

export function AgentSkillRemoveButton({
  removing,
  disabled,
  onClick
}: {
  removing: boolean
  disabled: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      type="button"
      variant="ghost-muted-destructive"
      size="sm"
      onClick={onClick}
      disabled={disabled || removing}
    >
      {removing ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
      {removing
        ? t('auto.components.settings.AgentSkillSetupPanel.removing', 'Removing...')
        : t('auto.components.settings.AgentSkillSetupPanel.removeLabel', 'Remove')}
    </Button>
  )
}

export function AgentSkillRemoveStatus({
  result,
  onDismiss,
  className
}: {
  result: SkillDeleteResult | null
  onDismiss: () => void
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!result) {
    return null
  }
  const lines = skillDeleteResultLines(result.skills, t)
  if (lines.length === 0) {
    return null
  }
  return (
    <div
      role="status"
      className={cn(
        'flex items-start gap-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5',
        className
      )}
    >
      <ul className="min-w-0 flex-1 space-y-0.5 py-0.5 text-xs text-muted-foreground">
        {lines.map((line) => (
          <li key={line.key} className="leading-snug">
            {line.label}
          </li>
        ))}
      </ul>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={onDismiss}
        aria-label={t('auto.components.skills.SkillDelete.dismissResults', 'Dismiss')}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  )
}
