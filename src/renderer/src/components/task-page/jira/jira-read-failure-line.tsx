import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/class-names'

/** One quiet line for a Jira read that failed, with the reasons behind Details. */
export function JiraReadFailureLine({
  icon,
  sentence,
  reasons,
  action,
  className
}: {
  icon?: React.ReactNode
  sentence: React.ReactNode
  reasons: readonly string[]
  action?: React.ReactNode
  className: string
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return (
    <div className={cn('text-muted-foreground', className)}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-start gap-2">
          {icon}
          <div className="flex min-w-0 flex-1 items-center">
            {sentence}
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" size="xs" className="-my-0.5 ml-1">
                {t('auto.components.TaskPage.40eaf2c27c', 'Details')}
                {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
              </Button>
            </CollapsibleTrigger>
          </div>
          {action}
        </div>
        <CollapsibleContent>
          <div className={cn(icon && 'pl-5.5')}>
            {reasons.map((reason) => (
              <p key={reason} className="mt-1 wrap-anywhere">
                {reason}
              </p>
            ))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
