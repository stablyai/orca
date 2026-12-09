import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useTabAgent } from '@/lib/agent-session/tab-identity/use-tab-agent'
import { revealWorkerPane } from '@/lib/open-orchestration-worker'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { BoundWorker } from '../../../../../shared/orchestration/workers/worker-auto-close'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { boundWorkerLink, findBoundWorkerTab } from './bound-worker-link'

// Splits the translated line at the worker's name, so each language keeps its own word order.
const NAME_SLOT = '\u0000'

export type BoundWorkerTitleDensity = 'full' | 'compact' | 'icon'

/** On a terminal that closes with a worker: the worker's agent icon and its tab's name, a link that
 *  focuses the worker's pane while it has one, plain text once it is gone. */
export function BoundWorkerTitle({
  boundTo,
  countdown,
  environmentId,
  density = 'full'
}: {
  boundTo: BoundWorker
  countdown: string | null
  environmentId: string | null
  density?: BoundWorkerTitleDensity
}): React.JSX.Element {
  const t = useTranslate()
  const tab = useAppStore((state) => findBoundWorkerTab(state.tabsByWorktree, boundTo))
  const link = boundWorkerLink(
    boundTo,
    tab,
    t('components.orchestration.workerAutoClose.boundFallbackName', 'its worker'),
    environmentId
  )
  const hideName = countdown !== null && density === 'icon'
  const line =
    countdown === null
      ? t('components.orchestration.workerAutoClose.boundRunning', 'Closes with {{worker}}', {
          worker: NAME_SLOT
        })
      : hideName
        ? t(
            'components.orchestration.workerAutoClose.bannerFinishedShort',
            'Closes in {{countdown}}',
            { countdown }
          )
        : density === 'compact'
          ? t(
              'components.orchestration.workerAutoClose.boundFinishedShort',
              '{{worker}} · closes in {{countdown}}',
              { worker: NAME_SLOT, countdown }
            )
          : t(
              'components.orchestration.workerAutoClose.boundFinished',
              '{{worker}} finished · closes in {{countdown}}',
              { worker: NAME_SLOT, countdown }
            )
  const [leading, trailing = ''] = hideName ? ['', line] : line.split(NAME_SLOT)
  const icon = link.tab ? (
    <TabAgentIcon tab={link.tab} />
  ) : boundTo.agent && isTuiAgent(boundTo.agent) ? (
    <AgentIcon agent={boundTo.agent} size={12} className="shrink-0" />
  ) : null
  const keepFullName = hideName || (countdown !== null && link.name.length <= 5)
  const floorWithIcon = !keepFullName && countdown !== null && icon !== null
  const floorTextOnly = !keepFullName && countdown !== null && icon === null
  const workerContent = hideName ? (
    icon
  ) : (
    <>
      {icon}
      <span className="min-w-0 truncate" title={link.name}>
        {link.name}
      </span>
    </>
  )
  const reveal = link.reveal
  return (
    <span className={cn('flex min-w-0 items-center', hideName && 'gap-0.5')}>
      {leading ? <span className="shrink-0 whitespace-pre">{leading}</span> : null}
      {!workerContent ? null : reveal ? (
        <Button
          type="button"
          variant="link"
          size="inlineInherit"
          title={hideName ? link.name : undefined}
          aria-label={hideName ? link.name : undefined}
          className={cn(
            'max-w-64 overflow-hidden align-bottom',
            keepFullName ? 'shrink-0' : 'shrink',
            floorWithIcon && 'min-w-15',
            floorTextOnly && 'min-w-11',
            countdown === null && 'min-w-0'
          )}
          onClick={() => revealWorkerPane(reveal.worktreeId, reveal.paneKey, reveal.hostId)}
        >
          {workerContent}
        </Button>
      ) : (
        <span
          title={hideName ? link.name : undefined}
          className={cn(
            'inline-flex max-w-64 items-center gap-1 overflow-hidden align-bottom',
            keepFullName ? 'shrink-0' : 'shrink',
            floorWithIcon && 'min-w-15',
            floorTextOnly && 'min-w-11',
            countdown === null && 'min-w-0'
          )}
        >
          {workerContent}
        </span>
      )}
      {trailing ? <span className="shrink-0 whitespace-pre">{trailing}</span> : null}
    </span>
  )
}

function TabAgentIcon({ tab }: { tab: TerminalTab }): React.JSX.Element | null {
  const agent = useTabAgent(tab)
  return agent ? <AgentIcon agent={agent} size={12} className="shrink-0" /> : null
}
