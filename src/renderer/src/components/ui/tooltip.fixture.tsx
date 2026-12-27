import { defineFixture } from '../../component-fixtures/component-fixture'
import { ShortcutKeyCombo } from './ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip'

const KEYS = ['⌘', '⌥', '⇧', 'E']

function Sample({
  side,
  label,
  variant
}: {
  side: 'top' | 'bottom' | 'left' | 'right'
  label: string
  variant?: 'notice-card'
}): React.JSX.Element {
  return (
    <Tooltip open>
      <TooltipTrigger asChild>
        <button type="button" className="h-7 w-9 rounded-[7px] bg-black/8 dark:bg-white/14" />
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={6} variant={variant}>
        <span className="flex items-center gap-2">
          {label}
          <ShortcutKeyCombo keys={KEYS} />
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

export const shortcutUnderArrow = defineFixture({
  width: 460,
  render: () => (
    <div className="flex flex-col bg-background px-4">
      <div className="flex h-24 items-start justify-center pt-3">
        <Sample side="bottom" label="新的手机模拟器" />
      </div>
      <div className="flex h-24 items-end justify-center pb-3">
        <Sample side="top" label="新的手机模拟器" />
      </div>
      <div className="flex h-20 items-center justify-start">
        <Sample side="right" label="Go" />
      </div>
      <div className="flex h-20 items-center justify-end">
        <Sample side="left" label="Go" />
      </div>
      <div className="flex h-32 items-start justify-center pt-3">
        <Sample side="bottom" label="New" variant="notice-card" />
      </div>
    </div>
  )
})
