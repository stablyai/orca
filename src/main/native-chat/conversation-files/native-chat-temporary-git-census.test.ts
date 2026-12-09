import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { assertTemporaryGitCensusComplete } from './native-chat-temporary-git-census'

it('accepts only confirmed absent paths inside the census, retaining data for existing paths, access errors and incomplete output', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-census-absence-'))
  try {
    const removed = join(directory, 'another-agent-test-directory')
    const scan = { code: 2, stderr: `rg: ${removed}: No such file or directory (os error 2)\n` }
    await expect(assertTemporaryGitCensusComplete(scan, [directory])).resolves.toBeUndefined()
    await mkdir(removed)
    await expect(assertTemporaryGitCensusComplete(scan, [directory])).rejects.toThrow(
      'census unavailable'
    )
    await rm(removed, { recursive: true })
    await expect(
      assertTemporaryGitCensusComplete(
        { code: 2, stderr: `rg: ${removed}: Permission denied (os error 13)\n` },
        [directory]
      )
    ).rejects.toThrow('census unavailable')
    await expect(
      assertTemporaryGitCensusComplete(scan, [join(directory, 'other-root')])
    ).rejects.toThrow('census unavailable')
    await expect(
      assertTemporaryGitCensusComplete({ ...scan, outputTruncated: true }, [directory])
    ).rejects.toThrow('census unavailable')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
