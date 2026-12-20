// A view's slug read (the new-workspace dialog) is no user act: its Git is background, so a stopped distro is not started (E9).
import { expect, it, vi } from 'vitest'

const gitExecFileAsync = vi.fn(async (_args: string[], _options: Record<string, unknown>) => ({
  stdout: 'https://github.com/acme/widgets.git\n',
  stderr: ''
}))

vi.mock('../../../git/command-runner/git-exec-file', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  gitExecFileAsync: (args: string[], options: Record<string, unknown>) =>
    gitExecFileAsync(args, options)
}))

import { getRepoSlugForView } from './repo-slug-upstream'

it('reads the origin URL as background Git', async () => {
  await getRepoSlugForView('/tmp/orca-slug-view-repo', null, {
    localGitExecOptions: { wslDistro: 'Ubuntu' }
  })

  const getUrl = gitExecFileAsync.mock.calls.find(([args]) => args.includes('get-url'))
  expect(getUrl?.[1]).toEqual(expect.objectContaining({ admissionTier: 'background' }))
})
