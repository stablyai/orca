import { mkdirSync } from 'node:fs'
import { vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../../../server/runtime-rpc'
import { STATUS_METHODS } from '../../host-management/status'
import { TERMINAL_QUERY_METHODS } from '../../terminal/terminal-query-methods'
import { ORCHESTRATION_METHODS } from '../orchestration'

export async function runPeerMailCli<Side extends { runtime: OrcaRuntimeService }>(
  side: Side,
  userDataPath: string,
  cliServers: Map<Side, OrcaRuntimeRpcServer>,
  args: string[]
) {
  for (const name of [
    'AGENT_SESSION_ID',
    'TERMINAL_HANDLE',
    'PANE_KEY',
    'PAIRING_CODE',
    'REMOTE_PAIRING',
    'ENVIRONMENT',
    'AGENT_LAUNCH_TOKEN'
  ]) {
    vi.stubEnv(`ORCA_${name}`, '')
  }
  for (const name of ['ID', 'INCARNATION', 'PROFILE_PATH']) {
    vi.stubEnv(`ORCA_RUNTIME_SOURCE_${name}`, '')
  }
  vi.stubEnv('ORCA_USER_DATA_PATH', userDataPath)
  if (!cliServers.has(side)) {
    mkdirSync(userDataPath, { recursive: true })
    const server = new OrcaRuntimeRpcServer({
      runtime: side.runtime,
      userDataPath,
      methods: [...STATUS_METHODS, ...TERMINAL_QUERY_METHODS, ...ORCHESTRATION_METHODS]
    })
    await server.start()
    cliServers.set(side, server)
  }
  const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
  process.exitCode = 0
  try {
    const cliPath = '../../../../../../cli/index'
    const { main } = await import(cliPath)
    await main(['orchestration', ...args, '--json', '--full'])
    const last: unknown = logs.mock.lastCall?.[0]
    return typeof last === 'string' ? JSON.parse(last) : undefined
  } finally {
    logs.mockRestore()
    process.exitCode = 0
  }
}
