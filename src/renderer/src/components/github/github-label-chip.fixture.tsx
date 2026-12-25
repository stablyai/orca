import { defineFixture } from '@/component-fixtures/component-fixture'
import { GHEditSectionLabelsColumn } from '@/components/github-item-dialog/edit-item-fields/gh-edit-section-labels'
import { GitHubLabelChip } from './github-label-chip'

const SAMPLE_LABELS = [
  'bug',
  'priority:high',
  'needs-triage',
  'enhancement',
  'help wanted',
  'wontfix',
  'uncolored'
]
const SAMPLE_COLORS: Record<string, string> = {
  bug: 'd73a4a',
  'priority:high': 'db6d28',
  'needs-triage': 'ffff00',
  enhancement: 'a2eeef',
  'help wanted': '008672',
  wontfix: 'ffffff'
}
const noop = (): void => {}

export const chipsAndFallback = defineFixture({
  width: 420,
  render: () => (
    <div className="flex flex-col gap-3 bg-background p-4 text-foreground">
      <div className="flex flex-wrap items-center gap-1.5">
        {SAMPLE_LABELS.map((name) => (
          <GitHubLabelChip key={name} name={name} color={SAMPLE_COLORS[name]} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {SAMPLE_LABELS.slice(0, 4).map((name) => (
          <GitHubLabelChip
            key={name}
            name={name}
            color={SAMPLE_COLORS[name]}
            className="px-2 py-0.5 text-2xs"
          />
        ))}
      </div>
    </div>
  )
})

export const labelPickerWithDots = defineFixture({
  width: 320,
  render: () => (
    <div className="w-64 bg-background p-4 text-foreground">
      <GHEditSectionLabelsColumn
        localLabels={['bug', 'priority:high', 'uncolored']}
        labelColors={SAMPLE_COLORS}
        repoLabels={{
          data: SAMPLE_LABELS,
          labelColors: SAMPLE_COLORS,
          loading: false,
          error: null
        }}
        repositoryLabelsUrl={null}
        isPending={false}
        popoverOpen
        onPopoverOpenChange={noop}
        onToggle={noop}
      />
    </div>
  )
})
