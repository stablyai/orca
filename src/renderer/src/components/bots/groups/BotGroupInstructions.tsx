import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_GROUP_INSTRUCTIONS_MAX_LENGTH } from '#shared/bots/groups/bot-group-pick'

/** Preserve Markdown indentation. A whitespace-only field clears the note on the host. */
export function useGroupInstructions(initial: string | undefined) {
  const [value, onChange] = useState(initial ?? '')
  const note = value.trim() ? value : undefined
  return { value, onChange, note, changed: note !== initial }
}

export function BotGroupInstructions({
  value,
  onChange,
  disabled
}: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hint = useId()
  const label = t('bots.groups.instructions', 'Group instructions')
  return (
    <div className="min-w-0 rounded-lg border border-border">
      <Collapsible>
        <CollapsibleTrigger variant="summary">
          <span className="font-medium text-foreground">{label}</span>
          <span className="ml-auto text-xs tabular-nums">
            {value.length} / {BOT_GROUP_INSTRUCTIONS_MAX_LENGTH}
          </span>
          <ChevronDown
            className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-180"
            aria-hidden
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="grid gap-2 px-2.5 pb-2.5">
            <p id={hint} className="text-xs text-muted-foreground">
              {t(
                'bots.groups.instructionsHint',
                'Bots on this and other computers get these notes with group messages. Commands such as /compact skip them. Clear the field to stop sharing.'
              )}
            </p>
            <Textarea
              aria-label={label}
              aria-describedby={hint}
              value={value}
              disabled={disabled}
              rows={4}
              maxLength={BOT_GROUP_INSTRUCTIONS_MAX_LENGTH}
              onChange={(event) => onChange(event.target.value)}
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
