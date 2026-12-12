import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { claudeLaunchResumesTranscript } from './claude-structured-launch-home'

const SESSION = '715b41f3-1111-4111-8111-111111111111'

let root: string | undefined

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = undefined
  }
})

it('starts a fresh conversation when the stored transcript is gone', async () => {
  root = await mkdtemp(join(tmpdir(), 'claude-missing-transcript-'))
  const claudeConfigDir = join(root, 'claude')
  const bucket = join(claudeConfigDir, 'projects', 'work')
  await mkdir(bucket, { recursive: true })
  const resumes = () =>
    claudeLaunchResumesTranscript({
      router: undefined,
      leafUuid: 'leaf-1',
      providerSessionId: SESSION,
      claudeConfigDir,
      recordHome: claudeConfigDir,
      cwd: '/work'
    })

  await expect(resumes()).resolves.toBe(false)
  await writeFile(join(bucket, `${SESSION}.jsonl`), '{}\n')
  await expect(resumes()).resolves.toBe(true)
})
