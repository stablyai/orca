import type { RemoteServerSelection } from '../hosts/remote-server-selection'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'

/** The connect command for this platform's usual shell: PowerShell has no printf and reads env vars as $env:NAME. */
export function linearConnectCommand(): string {
  const pipe =
    process.platform === 'win32' ? '$env:LINEAR_API_KEY |' : 'printf %s "$LINEAR_API_KEY" |'
  return `${pipe} ${resolveInvokedCliCommand()} linear connect`
}

/** A paired server refuses Linear access changes from a pairing's CLI; its own CLI makes them. */
export function linearConnectOnServerSteps(server: RemoteServerSelection): string {
  // No pipeline or binary name: the server's shell and installed CLI name may differ from this one's.
  // `--environment local` keeps a server shell that inherits a pairing selection on that server.
  return `The paired Quibo server selected by ${server.label} keeps its own Linear connection. Add it in Quibo under Settings > Integrations > Linear, with that server picked in the Host menu. Or on the server itself, run the Quibo CLI's \`linear connect --environment local\` with the API key on stdin.`
}

/** The runtime cannot know how this shell addressed it, so only the CLI can name the server. */
export function linearNotConnectedRecovery(
  server: RemoteServerSelection | undefined
): { nextSteps: string[] } | undefined {
  return server ? { nextSteps: [linearConnectOnServerSteps(server)] } : undefined
}
