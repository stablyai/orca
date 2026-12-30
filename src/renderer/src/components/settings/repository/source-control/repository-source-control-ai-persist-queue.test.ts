import { expect, it } from 'vitest'
import type { RepoSourceControlAiOverrides } from '#shared/source-control/ai/settings/source-control-ai-settings-types'
import type { SourceControlAiRepoUpdate } from '#shared/source-control/ai/settings/source-control-ai-recipe-save'
import { createRepoAiPersistQueue } from './repository-source-control-ai-persist-queue'

function createDeferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

it('advances the persisted baseline after unmount so queued writes keep earlier changes', async () => {
  let persisted: RepoSourceControlAiOverrides = { enabled: true }
  let mounted = true
  const writes: SourceControlAiRepoUpdate['sourceControlAi'][] = []
  const errors: string[] = []
  const firstWrite = createDeferred<boolean>()

  const queue = createRepoAiPersistQueue({
    getRepoId: () => 'repo-1',
    getPersisted: () => persisted,
    setPersisted: (value) => {
      persisted = value
    },
    updateRepo: async (_repoId, updates) => {
      writes.push(updates.sourceControlAi)
      if (writes.length === 1) {
        return firstWrite.promise
      }
      return true
    },
    isMounted: () => mounted,
    onError: (message) => {
      errors.push(message)
    }
  })

  const disablePromise = queue.persistTransform((base) => ({ ...base, enabled: false }))
  mounted = false
  const commandPromise = queue.persistTransform((base) => ({
    ...base,
    customAgentCommand: 'ollama run llama3.1 {prompt}'
  }))

  firstWrite.resolve(true)
  await expect(Promise.all([disablePromise, commandPromise])).resolves.toEqual([true, true])

  expect(writes).toEqual([
    { enabled: false },
    { enabled: false, customAgentCommand: 'ollama run llama3.1 {prompt}' }
  ])
  expect(persisted).toEqual({
    enabled: false,
    customAgentCommand: 'ollama run llama3.1 {prompt}'
  })
  expect(errors).toEqual([])
})

it('does not advance the baseline or report UI errors when a write fails after unmount', async () => {
  let persisted: RepoSourceControlAiOverrides = { enabled: true }
  let mounted = true
  const writes: SourceControlAiRepoUpdate['sourceControlAi'][] = []
  const errors: string[] = []
  const firstWrite = createDeferred<boolean>()

  const queue = createRepoAiPersistQueue({
    getRepoId: () => 'repo-1',
    getPersisted: () => persisted,
    setPersisted: (value) => {
      persisted = value
    },
    updateRepo: async (_repoId, updates) => {
      writes.push(updates.sourceControlAi)
      if (writes.length === 1) {
        return firstWrite.promise
      }
      return true
    },
    isMounted: () => mounted,
    onError: (message) => {
      errors.push(message)
    }
  })

  const disablePromise = queue.persistTransform((base) => ({ ...base, enabled: false }))
  mounted = false
  const commandPromise = queue.persistTransform((base) => ({
    ...base,
    customAgentCommand: 'ollama run llama3.1 {prompt}'
  }))

  firstWrite.resolve(false)
  await expect(Promise.all([disablePromise, commandPromise])).resolves.toEqual([false, true])

  expect(writes).toEqual([
    { enabled: false },
    { enabled: true, customAgentCommand: 'ollama run llama3.1 {prompt}' }
  ])
  expect(persisted).toEqual({
    enabled: true,
    customAgentCommand: 'ollama run llama3.1 {prompt}'
  })
  expect(errors).toEqual([])
})
