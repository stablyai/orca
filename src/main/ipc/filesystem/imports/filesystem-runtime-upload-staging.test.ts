import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { stageOneSourceForRuntimeUpload } from './filesystem-runtime-upload-staging'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true }))
  )
})

it('preserves a backslash in a POSIX upload filename', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-runtime-upload-'))
  temporaryDirectories.push(directory)
  const sourceDirectory = join(directory, 'source')
  await mkdir(sourceDirectory)
  await writeFile(join(sourceDirectory, 'srv-my\\x2ddata.mount'), 'unit')

  const result = await stageOneSourceForRuntimeUpload(sourceDirectory)

  expect(result).toMatchObject({
    status: 'staged',
    kind: 'directory',
    entries: [{ relativePath: '' }, { relativePath: 'srv-my\\x2ddata.mount' }]
  })
})
