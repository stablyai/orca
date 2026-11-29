import { expect, it, vi } from 'vitest'

const ghExecFileAsync = vi.hoisted(() => vi.fn())
vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync }))

import { checkOrcaStarred, starOrca } from './orca-star'

it('does not probe or mutate the Orca repository star state', async () => {
  await expect(checkOrcaStarred()).resolves.toBeNull()
  await expect(starOrca()).resolves.toBe(false)
  expect(ghExecFileAsync).not.toHaveBeenCalled()
})
