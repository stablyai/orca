import { TerminalLimitUpdateParams } from '../../../../../shared/rpc-contract/terminal/terminal-limit-params'
import { TerminalDaemonRestartSeveredParams } from '../../../../../shared/rpc-contract/terminal/terminal-daemon-params'
import {
  readSeveredDaemonStatus,
  restartSeveredDaemon
} from '../../../../daemon/providers/lifecycle/daemon-host-image-state'
import { defineMethod } from '../../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const TERMINAL_DAEMON_METHODS = [
  defineMethod({
    name: 'terminalDaemon.limit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }): Promise<RpcResultByMethod['terminalDaemon.limit']> =>
      runtime.parts.input.terminalLimit()
  }),
  defineMethod({
    name: 'terminalDaemon.setLimit',
    permission: 'host-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: TerminalLimitUpdateParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['terminalDaemon.setLimit']> =>
      runtime.parts.input.terminalLimit(params)
  }),
  defineMethod({
    name: 'terminalDaemon.severedStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    // Why `daemon` is additive: older CLIs read only `severed`.
    handler: async (): Promise<RpcResultByMethod['terminalDaemon.severedStatus']> => ({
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
    callers: { phone: 'refused', teammate: 'refused' },
    params: TerminalDaemonRestartSeveredParams,
    handler: async (params): Promise<RpcResultByMethod['terminalDaemon.restartSevered']> =>
      restartSeveredDaemon(params)
  })
]
