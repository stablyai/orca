import {
  getCommitMessageModelDiscoveryHostKeyForScope,
  getRepoCommitMessageModelDiscoveryHostKey,
  LOCAL_COMMIT_MESSAGE_HOST_KEY
} from '../../../../../../shared/source-control/ai/generation/commit-message-host-key'

type RepoHost = { connectionId?: string | null; executionHostId?: string | null }

/** Where a text action's models are saved: its repository's host, the Settings host, or this computer. */
export function textActionModelDiscoveryHostKey(args: {
  repo?: RepoHost | null
  remoteEnvironmentId?: string
}): string {
  if (args.repo) {
    return getRepoCommitMessageModelDiscoveryHostKey(args.repo)
  }
  return args.remoteEnvironmentId
    ? getCommitMessageModelDiscoveryHostKeyForScope(`runtime:${args.remoteEnvironmentId}`)
    : LOCAL_COMMIT_MESSAGE_HOST_KEY
}

/** One in-flight listing per destination catalog: a host's own settings and this device's are separate. */
export function textActionModelDiscoveryPendingKey(args: {
  hostKey: string
  remoteEnvironmentId?: string
  pairingRevision?: string
  agent: string
  catalog: 'this-device' | 'host'
}): string {
  const host = args.remoteEnvironmentId
    ? `${args.remoteEnvironmentId}@${args.pairingRevision ?? ''}`
    : args.hostKey
  return `${host} ${args.agent} ${args.catalog}`
}
