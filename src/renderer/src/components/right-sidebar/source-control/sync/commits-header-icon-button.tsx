import type React from 'react'
import { Button } from '@/components/ui/button'

// Every Commits header action shares this so new ones keep the same size and muted color.
export function CommitsHeaderIconButton(
  props: Omit<React.ComponentProps<typeof Button>, 'className' | 'variant' | 'size'>
): React.JSX.Element {
  return (
    <Button type="button" variant="ghost-muted" size="icon-xs" className="my-auto" {...props} />
  )
}
