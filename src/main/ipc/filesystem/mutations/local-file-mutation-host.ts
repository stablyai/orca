import type { SshMutationExpectation } from '#shared/remote-runtime/ssh/ssh-types'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { assertSshMutationExpectation } from '../../../ssh/connection/authority/ssh-connection-generation'

/** Refuses a file change meant for another host, or for an SSH host, which only that host's Orca server may change. */
export function assertLocalFileMutationHost(
  args: { connectionId?: string } & SshMutationExpectation
): void {
  assertSshMutationExpectation(
    args.connectionId,
    args.expectedSshTargetId,
    args.expectedSshConnectionGeneration,
    args.expectedExecutionHostId
  )
  if (args.connectionId) {
    throw new SshHostNotServedError(args.connectionId)
  }
}
