import type React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboWorkItemSource } from './quibo-work-items'

/** A button that acts on the item's own computer, disabled when that computer is unknown. */
export function QuiboSourceActionButton({
  source,
  disabled,
  ...props
}: React.ComponentProps<'button'> & {
  source: QuiboWorkItemSource | null
}): React.JSX.Element {
  const t = useTranslate()
  if (source) {
    return <button type="button" disabled={disabled} {...props} />
  }
  const hint = t(
    'quibo.shell.pickComputerFirst',
    'Pick the computer this came from in the status bar, then try again.'
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Why a wrapper: a disabled button gets no pointer or focus events. */}
        <span className="inline-flex cursor-not-allowed" tabIndex={0} aria-label={hint}>
          <button type="button" {...props} disabled />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}
