import type { ReactNode, RefObject } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import { ProjectOptionMark } from './ProjectComboboxRow'

export function ProjectRowDivider() {
  return <span className="mx-1 h-4 w-px shrink-0 bg-border" />
}

/** The row at its natural width, unseen, so the shown chips never affect how many fit. */
export function StartPageProjectRowSizer({
  sizerRef,
  chat,
  options,
  more
}: {
  sizerRef: RefObject<HTMLDivElement | null>
  chat: ReactNode
  options: readonly NewWorkspaceProjectOption[]
  more: ReactNode
}) {
  return (
    <div aria-hidden="true" className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
      <div ref={sizerRef} className="flex w-max items-center gap-1.5">
        {chat ? (
          <span data-sizer="fixed" className="flex items-center gap-1.5">
            <Button asChild variant="choice-toggle-quiet" size="choice">
              <span>{chat}</span>
            </Button>
            <ProjectRowDivider />
          </span>
        ) : null}
        {options.map((option) => (
          <Button key={option.id} asChild variant="choice-toggle" size="choice">
            <span data-sizer="project" data-sizer-id={option.id} className="max-w-48">
              <ProjectOptionMark option={option} />
              <span className="min-w-0 flex-auto truncate">{option.displayName}</span>
            </span>
          </Button>
        ))}
        <span data-sizer="smallest" className="w-24" />
        <Button asChild variant="choice-chip" size="xs">
          <span data-sizer="fixed">
            {more}
            <ChevronDown className="size-3.5" />
          </span>
        </Button>
      </div>
    </div>
  )
}
