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

/** On a terminal that closes with a worker: the worker's agent icon and its tab's name, a link that
 *  focuses the worker's pane while it has one, plain text once it is gone. */
export function BoundWorkerTitle({
  boundTo,
  countdown,
  environmentId
}: {
  boundTo: BoundWorker
  countdown: string | null
  environmentId: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const tab = useAppStore((state) => findBoundWorkerTab(state.tabsByWorktree, boundTo))
  const link = boundWorkerLink(
    boundTo,
    tab,
    t('components.orchestration.workerAutoClose.boundFallbackName', 'its worker'),
    environmentId
  )
  const line =
    countdown === null
      ? t('components.orchestration.workerAutoClose.boundRunning', 'Closes with {{worker}}', {
          worker: NAME_SLOT
        })
      : t(
          'components.orchestration.workerAutoClose.boundFinished',
          '{{worker}} finished · Closes in {{countdown}}',
          { worker: NAME_SLOT, countdown }
        )
  const [before, after = ''] = line.split(NAME_SLOT)
  const icon = link.tab ? (
    <TabAgentIcon tab={link.tab} />
  ) : boundTo.agent && isTuiAgent(boundTo.agent) ? (
    <AgentIcon agent={boundTo.agent} size={12} className="shrink-0" />
  ) : null
  const name = (
    <span className="min-w-0 truncate" title={link.name}>
      {link.name}
    </span>
  )
  const reveal = link.reveal
  return (
    <span className="flex min-w-0 items-center">
      {before ? <span className="shrink-0 whitespace-pre">{before}</span> : null}
      {reveal ? (
        <Button
          type="button"
          variant="link"
          size="inlineInherit"
          className="min-w-0 max-w-64 shrink overflow-hidden align-bottom"
          onClick={() => revealWorkerPane(reveal.worktreeId, reveal.paneKey, reveal.hostId)}
        >
          {icon}
          {name}
        </Button>
      ) : (
        <span className="inline-flex min-w-0 max-w-64 shrink items-center gap-1 overflow-hidden align-bottom">
          {icon}
          {name}
        </span>
      )}
      {after ? <span className="shrink-0 whitespace-pre">{after}</span> : null}
    </span>
  )
}

function TabAgentIcon({ tab }: { tab: TerminalTab }): React.JSX.Element | null {
  const agent = useTabAgent(tab)
  return agent ? <AgentIcon agent={agent} size={12} className="shrink-0" /> : null
}
