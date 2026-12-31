import { Terminal } from 'lucide-react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { TabHoverCard } from './TabHoverCard'
import { TabStripTooltipProvider } from './TabStripTooltipProvider'
import { TAB_LABEL_WIDTH_CLASSES } from './tab-width-rules'

function preview(width: number, title: string): React.JSX.Element {
  return (
    <TabHoverCard title={title} programName="Codex" icon={<Terminal className="size-4" />}>
      <div
        tabIndex={0}
        style={{ width }}
        className="flex h-8 items-center gap-1 border border-border bg-background px-2 text-xs text-foreground"
      >
        <Terminal className="size-3 shrink-0" />
        <span className={TAB_LABEL_WIDTH_CLASSES}>{title}</span>
      </div>
    </TabHoverCard>
  )
}

export const adjacentTabs = defineFixture({
  width: 400,
  render: () => (
    <div className="h-48 p-4">
      <div data-tab-strip-scroller="" className="flex w-fit gap-tab-strip-gap">
        <TabStripTooltipProvider>
          {preview(140, 'First tab')}
          {preview(80, 'A longer second tab')}
        </TabStripTooltipProvider>
      </div>
    </div>
  )
})
