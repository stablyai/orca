import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'

export type PolytokenWslRelayLaunch = {
  signal: AbortSignal
  release: () => void
}

export async function withPolytokenWslRelayLaunch<T>(
  args: {
    enabled: boolean
    ptyId?: string
    launchAgent?: TuiAgent
    env?: Record<string, string>
    isValidPtyId?: (ptyId: string) => boolean
    beginLaunch?: (paneKey: string, ptyId?: string) => PolytokenWslRelayLaunch
  },
  run: (launchSignal?: AbortSignal) => Promise<T>
): Promise<T> {
  const paneKey =
    args.enabled &&
    args.launchAgent === 'polytoken' &&
    args.ptyId &&
    (!args.isValidPtyId || args.isValidPtyId(args.ptyId)) &&
    args.env?.ORCA_AGENT_LAUNCH_TOKEN
      ? args.env.ORCA_PANE_KEY
      : undefined
  const begin = args.beginLaunch ?? agentHookServer.beginRelayLaunch
  const launch = paneKey ? begin(paneKey, args.ptyId) : undefined
  try {
    return await run(launch?.signal)
  } catch (error) {
    launch?.release()
    throw error
  }
}
