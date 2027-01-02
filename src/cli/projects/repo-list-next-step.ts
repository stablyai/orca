import type { RemoteServerSelection } from '../hosts/remote-server-selection'

/** A paired server's projects are not the local list, so the listing must go to that same server. */
export function repoListNextStep(server: RemoteServerSelection | undefined): string {
  if (server?.flag) {
    return `Run \`orca repo list ${server.flag}\` to see each project id and name on that server.`
  }
  return server
    ? `Run \`orca repo list\` to see each project id and name on the paired server selected by ${server.label}.`
    : 'Run `orca repo list` to see each project id and name.'
}
