// Before a worker starts on a paired server (a bot's `worker-start --on`): an Orca Cloud workspace
// is woken and its agent's sign-in checked first, so the worker runs instead of the start failing on
// a sleeping server or the agent waiting at a login prompt. The desktop installs the check; a host
// with no Orca Cloud (orcad, the web client) has none and starts as before.

export type CloudWorkerServerPrepArgs = {
  environmentId: string
  /** The server's saved name, for messages. */
  serverName: string
  /** The worker's agent, when the start names one; a send or stop names none. */
  agent?: string
}

export type CloudWorkerServerPrep = (args: CloudWorkerServerPrepArgs) => Promise<void>

let installed: CloudWorkerServerPrep | null = null

export function setCloudWorkerServerPrep(next: CloudWorkerServerPrep | null): void {
  installed = next
}

/** Throws (with nothing started) when the cloud workspace can't take the worker. */
export async function prepareCloudWorkerServer(args: CloudWorkerServerPrepArgs): Promise<void> {
  await installed?.(args)
}
