import { TerminalLimitUpdateParams } from '../../../../../shared/rpc-contract/terminal/terminal-limit-params'
import {
  SettlePausedProcessesParams,
  TerminalDaemonRestartSeveredParams
} from '../../../../../shared/rpc-contract/terminal/terminal-daemon-params'
import {
  listPausedProcessTrees,
  settlePausedProcessTree
} from '../../../../daemon/admission/paused-process-trees'
import { getDaemonRuntimeDirPath } from '../../../../daemon/launch/daemon-launch-paths'
import {
  readSeveredDaemonStatus,
  restartSeveredDaemon
} from '../../../../daemon/providers/lifecycle/daemon-host-image-state'
import { defineMethod } from '../../core'

export const TERMINAL_DAEMON_METHODS = [
  defineMethod({
    name: 'terminalDaemon.limit',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.terminalLimit()
  }),
  defineMethod({
    name: 'terminalDaemon.setLimit',
    permission: 'host-admin',
    share: 'not-shared',
    params: TerminalLimitUpdateParams,
    handler: async (params, { runtime }) => runtime.terminalLimit(params)
  }),
  defineMethod({
    name: 'terminalDaemon.severedStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    // Why `daemon` is additive: older CLIs read only `severed`.
    handler: async () => ({
      severed: await readSeveredDaemonStatus(),
      // Import the probe lazily to avoid loading daemon providers with the RPC table.
      daemon: await (
        await import('../../../../daemon/health/daemon-liveness-report')
      ).readTerminalDaemonLiveness()
    })
  }),
  defineMethod({
    name: 'terminalDaemon.restartSevered',
    permission: 'host-admin',
    share: 'not-shared',
    params: TerminalDaemonRestartSeveredParams,
    handler: async (params) => restartSeveredDaemon(params)
  }),
  defineMethod({
    name: 'terminalDaemon.pausedProcesses',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => ({
      trees: (await listPausedProcessTrees(getDaemonRuntimeDirPath())).map((tree) => {
        const title = runtime.getTerminalTabTitle(tree.sessionId)
        return title ? { ...tree, title } : tree
      })
    })
  }),
  defineMethod({
    name: 'terminalDaemon.settlePausedProcesses',
    permission: 'workspace',
    share: 'not-shared',
    params: SettlePausedProcessesParams,
    handler: async ({ id, action }) => ({
      outcome: await settlePausedProcessTree(getDaemonRuntimeDirPath(), id, action)
    })
  })
]
