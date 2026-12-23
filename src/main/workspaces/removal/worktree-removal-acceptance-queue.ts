import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'

const acceptanceQueueByRepo = new Map<string, Promise<void>>()

/** Serialize hooks/preflight/teardown per repo to avoid ref-lock races; checkout deletion runs separately. */
export function runSerializedWorktreeRemovalAcceptance<T>(
  repoPath: string,
  accept: (queue: { waited: boolean }) => Promise<T>
): Promise<T> {
  const waited = acceptanceQueueByRepo.has(repoPath)
  return runKeyedSerializedOperation(acceptanceQueueByRepo, repoPath, () => accept({ waited }))
}
