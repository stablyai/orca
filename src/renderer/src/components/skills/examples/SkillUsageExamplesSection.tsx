import { useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { SkillUsageExample } from '@/lib/skills/examples/skill-usage-example'
import { SkillUsageExampleDialog } from './SkillUsageExampleDialog'
import { SettingsGroupHeader } from '../../settings/section-layout/SettingsGroup'

// Share example-card dialogs so orchestration and Linear stay consistent.
export function SkillUsageExamplesSection({
  heading,
  description,
  examples,
  resolveIcon,
  slashCommand
}: {
  heading: string
  description: string
  examples: readonly SkillUsageExample[]
  resolveIcon: (example: SkillUsageExample) => LucideIcon
  slashCommand: string
}): React.JSX.Element {
  const [selectedExampleId, setSelectedExampleId] = useState<string | null>(null)

  return (
    // Why: the example rows are already bordered cards, so they sit on the heading's rail with no group card around them.
    <section data-settings-group="" className="@container/examples space-y-3">
      <SettingsGroupHeader title={heading} description={description} />
      <div className="grid gap-2 @min-[520px]/examples:grid-cols-2">
        {examples.map((example) => {
          const Icon = resolveIcon(example)
          return (
            <Button
              key={example.id}
              type="button"
              variant="outline"
              className="h-auto w-full items-start justify-start @min-[520px]/examples:last:odd:col-span-2 whitespace-normal text-left"
              onClick={() => setSelectedExampleId(example.id)}
            >
              <div className="flex items-start gap-3">
                <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
                  <Icon className="size-4" />
                </div>
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-medium text-foreground">{example.title}</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">{example.summary}</p>
                </div>
              </div>
            </Button>
          )
        })}
      </div>

      {examples.map((example) => (
        <SkillUsageExampleDialog
          key={`${example.id}-dialog`}
          example={example}
          icon={resolveIcon(example)}
          slashCommand={example.slashCommand ?? slashCommand}
          open={selectedExampleId === example.id}
          onOpenChange={(open) => setSelectedExampleId(open ? example.id : null)}
        />
      ))}
    </section>
  )
}
