import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'

const mutationByStore = new WeakMap<object, Set<string>>()

export async function withProjectPathMutation<T>(
  store: object,
  repo: Repo,
  work: () => Promise<T>
): Promise<T> {
  const key = JSON.stringify([getRepoExecutionHostId(repo), repo.id])
  const pending = mutationByStore.get(store) ?? new Set<string>()
  if (pending.has(key)) {
    throw new Error(
      'This project is already being relocated or removed. Try again after it finishes.'
    )
  }
  mutationByStore.set(store, pending)
  pending.add(key)
  try {
    return await work()
  } finally {
    pending.delete(key)
  }
}
