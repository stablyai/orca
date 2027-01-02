import type { PtyConnectionDeps } from '../../pty-connection/pty-connection-deps'
import type { PtyPaneStartup } from '../../pty-connection/startup/pty-pane-startup'

type SplitStartupPayload = Pick<NonNullable<PtyPaneStartup>, 'command' | 'env'>

export function splitPaneWithOneShotStartup<TPane>(
  deps: Pick<PtyConnectionDeps, 'startup'>,
  startup: SplitStartupPayload,
  splitPane: () => TPane
): TPane {
  deps.startup = startup
  try {
    return splitPane()
  } finally {
    deps.startup = null
  }
}
