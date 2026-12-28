/** ssh: identifies a target this process cannot serve; managed servers route through runtime:. */
const SSH_HOST_NOT_SERVED_MESSAGE =
  'Remote connection dropped. Click Reconnect on the SSH target before retrying.'

/** Reconnecting cannot help before those projects are moved. */
export const SSH_HOST_UNMOVED_PROJECTS_MESSAGE =
  'This computer has projects or folders for this host that its Orca server doesn’t have yet, often added by an older version of Orca. Move them to this host’s Orca server in SSH Hosts settings to continue.'

let holdsUnmovedProjects = (_connectionId: string): boolean => false

/** Set by the target registry: importing it here would pull the SSH stack into the CLI. */
export function setSshHostUnmovedProjectsCheck(check: (connectionId: string) => boolean): void {
  holdsUnmovedProjects = check
}

export const sshHostNotServedMessage = (connectionId: string): string =>
  holdsUnmovedProjects(connectionId)
    ? SSH_HOST_UNMOVED_PROJECTS_MESSAGE
    : SSH_HOST_NOT_SERVED_MESSAGE

/** Reconnecting cannot help: only the host's Orca server could delete there, and it lacks this project. */
export const SSH_WORKTREE_REMOVAL_NOT_SERVED_MESSAGE =
  'Orca can’t delete this workspace on its SSH host because its project isn’t served by Orca’s server there. Remove it from Orca instead; files on the host are left untouched.'

export const SSH_GIT_RECONNECT_MESSAGE =
  'SSH Git provider is not available. Reconnect to this target and try again.'

// Preserve Error: message through Electron IPC; a custom name would change renderer-visible errors.
export class SshHostNotServedError extends Error {
  readonly code = 'ssh_host_not_served'

  constructor(
    readonly connectionId: string,
    message: string = sshHostNotServedMessage(connectionId)
  ) {
    super(message)
  }
}
