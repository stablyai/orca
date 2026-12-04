import type { RemoteServerSelection } from '../hosts/remote-server-selection'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'

/** The connect command for this platform's usual shell: PowerShell has no printf and reads env vars as $env:NAME. */
export function linearConnectCommand(): string {
  const pipe =
    process.platform === 'win32' ? '$env:LINEAR_API_KEY |' : 'printf %s "$LINEAR_API_KEY" |'
  return `${pipe} ${resolveInvokedCliCommand()} linear connect`
}

/** A paired server takes Linear access changes from a person in Orca, or from the CLI on the server itself. */
export function linearConnectOnServerSteps(server: RemoteServerSelection): string {
  // No pipeline here: the server's shell may differ from this one's.
  return `The paired Orca server selected by ${server.label} keeps its own Linear connection. Add it in Orca under Settings > Integrations > Linear for that server. Or run \`orca linear connect\` on the server itself, with the API key on stdin.`
}

/** The runtime cannot know how this shell addressed it, so only the CLI can name the server. */
export function linearNotConnectedRecovery(
  server: RemoteServerSelection | undefined
): { nextSteps: string[] } | undefined {
  return server ? { nextSteps: [linearConnectOnServerSteps(server)] } : undefined
}
