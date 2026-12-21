import React from 'react'
import { Info } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Translate } from '@/i18n/use-translate'
import type { ProgramMemory } from '../../../../../../shared/diagnostics/process-stats-types'
import { formatMemoryCompact } from './resource-usage-metrics'

/** What the Agents and Other terminals figures are made of, so a helper every session repeats stands out. */
export function ProgramBreakdown({
  programs,
  t
}: {
  programs: readonly ProgramMemory[]
  t: Translate
}): React.JSX.Element {
  return (
    <div className="mt-2.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            className="inline-flex items-center gap-1 rounded-sm text-2xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('resourceManager.programs.title', 'Largest programs in terminals and chats')}
            <Info className="size-3" aria-hidden />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="max-w-[260px]">
          {t(
            'resourceManager.programs.hint',
            'Each agent session starts its own copy of the MCP servers it loads, so a server enabled for every project runs once per session.'
          )}
        </TooltipContent>
      </Tooltip>
      <ul className="mt-1 flex flex-col gap-0.5">
        {programs.map((program) => (
          <li key={program.name} className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 max-w-[40%] truncate font-mono" title={program.name}>
              {program.name}
            </span>
            <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
              {t('resourceManager.programs.processes', '{{count}} processes', {
                count: program.processes,
                defaultValue_one: '{{count}} process'
              })}
              {' · '}
              {t('resourceManager.programs.sessions', '{{count}} sessions', {
                count: program.sessions,
                defaultValue_one: '{{count}} session'
              })}
            </span>
            <span className="shrink-0 whitespace-nowrap">
              {formatMemoryCompact(program.memory)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
