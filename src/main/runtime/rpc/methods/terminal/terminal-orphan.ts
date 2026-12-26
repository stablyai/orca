import { defineLayoutWriteMethod } from '../../layout-write-method'
import { TerminalAdoptOrphans } from '../../../../../shared/rpc-contract/terminal/terminal-orphan-params'

export const TERMINAL_ORPHAN_METHODS = [
  defineLayoutWriteMethod({
    name: 'terminal.adoptOrphans',
    // Adopting before placement could adopt a PTY the host is about to place itself.
    requires: ['unshownPlacement'],
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'hostList' }
    },
    params: TerminalAdoptOrphans,
    handler: async (params, { runtime }) => runtime.parts.recovery.adoptTerminalOrphans(params)
  })
]
