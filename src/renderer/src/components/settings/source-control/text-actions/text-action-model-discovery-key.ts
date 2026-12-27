import {
  getCommitMessageModelDiscoveryHostKeyForScope,
  getRepoCommitMessageModelDiscoveryHostKey,
  LOCAL_COMMIT_MESSAGE_HOST_KEY
} from '#shared/source-control/ai/generation/commit-message-host-key'

type RepoHost = { connectionId?: string | null; executionHostId?: string | null }

/** Where a text action's models are saved: its repository's host, the Settings host, or this computer. */
export function textActionModelDiscoveryHostKey(args: {
  repo?: RepoHost | null
  remoteEnvironmentId?: string
  catalog: 'this-device' | 'host'
}): string {
  if (args.repo) {
    return getRepoCommitMessageModelDiscoveryHostKey(args.repo)
  }
  // A host's own settings accept only its local discovery namespace; the runtime key is for catalogs stored here.
  if (args.catalog === 'host') {
    return LOCAL_COMMIT_MESSAGE_HOST_KEY
  }
  return args.remoteEnvironmentId
    ? getCommitMessageModelDiscoveryHostKeyForScope(`runtime:${args.remoteEnvironmentId}`)
    : LOCAL_COMMIT_MESSAGE_HOST_KEY
}

/** One in-flight listing per destination catalog: a host's own settings and this device's are separate. */
export function textActionModelDiscoveryPendingKey(args: {
  hostKey: string
  remoteEnvironmentId?: string
  pairingRevision?: number
  agent: string
  catalog: 'this-device' | 'host'
}): string {
  const host = args.remoteEnvironmentId
    ? `${args.remoteEnvironmentId}@${args.pairingRevision ?? ''}`
    : args.hostKey
  return `${host} ${args.agent} ${args.catalog}`
}
