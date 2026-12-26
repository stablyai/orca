import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WindowGraphPart } from './window-graph-part'

/** Publish readiness without a renderer so status and session-tab inventory do not wait forever. */
export function publishHeadlessRuntimeGraph(
  graph: Pick<WindowGraphPart, 'syncWindowGraph'>,
  options?: { permanentHeadless?: boolean }
): void {
  graph.syncWindowGraph(
    HEADLESS_RUNTIME_WINDOW_ID,
    { tabs: [], leaves: [] },
    {
      includeAgentSenders: false,
      ...(options?.permanentHeadless === false ? { permanentHeadless: false } : {})
    }
  )
}
