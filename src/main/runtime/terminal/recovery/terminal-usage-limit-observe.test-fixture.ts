import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import type { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { TerminalUsageLimit } from './terminal-usage-limit'
import { makeRow, movedToDone, NOW } from './terminal-usage-limit.test-fixture'

export function observeTerminalLimit(
  adapter: AutomaticSwitchAdapter,
  mover: AutomaticPaneMover,
  paneKey: string,
  timing: 'hidden' | 'late' | 'reattach' | 'live' | 'live changed' | undefined,
  changeAssignment: () => void
) {
  const row = makeRow({ paneKey, agentType: adapter.provider })
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([[adapter.provider, adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({
      variable: adapter.provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR',
      path: '/tmp/a'
    }),
    readHookRow: () => row,
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    now: Date.now
  })
  const terminal = adapter.terminal!
  const paneForKey = terminal.paneForKey!
  const live = timing === 'live' || timing === 'live changed'
  let hidden = timing === 'hidden' || timing === 'reattach' || live
  terminal.paneForKey = (key) => (hidden ? null : paneForKey(key))
  if (timing === 'reattach' || live) {
    if (live) {
      trigger.observe(movedToDone({ paneKey }))
    } else {
      trigger.reconcileHydratedPane(paneKey)
    }
    void trigger.awaitLimitSwitch(paneKey, row.stateStartedAt)!.then(() => {
      if (timing !== 'live') {
        changeAssignment()
      }
      if (timing === 'live changed') {
        // Replayed status can have a new timestamp for the same underlying turn.
        row.stateStartedAt = NOW
      }
      hidden = false
      trigger.reconcileHydratedPane(paneKey)
      trigger.reconcileHydratedPane(paneKey)
    })
  } else {
    if (timing) {
      const warm = Promise.withResolvers<boolean>()
      terminal.warm = () => warm.promise
      setTimeout(
        () => {
          changeAssignment()
          hidden = false
          warm.resolve(true)
        },
        timing === 'late' ? 91_000 : 1
      )
    }
    trigger.observe(movedToDone({ paneKey }))
  }
  return () => trigger.awaitLimitSwitch(paneKey, row.stateStartedAt)
}
