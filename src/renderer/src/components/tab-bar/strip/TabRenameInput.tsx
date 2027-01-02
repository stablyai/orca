import * as React from 'react'
import { Input } from '@/components/ui/input'

const TAB_RENAME_INPUT_STYLE: React.CSSProperties = { font: 'inherit' }

export const TabRenameInput = React.forwardRef<
  HTMLInputElement,
  Omit<
    React.ComponentProps<typeof Input>,
    'surface' | 'density' | 'className' | 'style' | 'spellCheck'
  >
>(function TabRenameInput(props, ref) {
  return (
    <Input
      ref={ref}
      surface="inline"
      data-tab-rename-input="true"
      className="min-w-0 flex-1"
      style={TAB_RENAME_INPUT_STYLE}
      spellCheck={false}
      {...props}
    />
  )
})
