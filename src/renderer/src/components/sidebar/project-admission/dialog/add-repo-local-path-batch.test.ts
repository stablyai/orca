import { expect, it } from 'vitest'
import { addLocalPathsForGeneration } from './add-repo-local-path-batch'

it('settles a throwing local add instead of rejecting the whole browse', async () => {
  const outcome = await addLocalPathsForGeneration({
    paths: ['/tmp/app'],
    source: 'local_folder_picker',
    gen: 1,
    isCurrentGen: () => true,
    activeRuntimeEnvironmentId: null,
    addLocalPathForGeneration: async () => {
      throw new Error('scan failed')
    },
    onGitRepoReady: async () => {}
  })

  expect(outcome).toBe('unsettled')
})
