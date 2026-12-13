import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { renameLocalPathSerializedByDestination } from '../../../../filesystem/destination-serialized-local-rename'
import { FILE_WRITE_REFUSED_CODE } from '../../../../../shared/file-write/file-write-disk-precondition'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { FILE_MUTATION_METHODS } from './files-mutation-methods'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-files-rename-refusal-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

it('answers a rename blocked by an existing destination with the refusal code', async () => {
  await writeFile(join(root, 'notes.md'), 'notes')
  await writeFile(join(root, 'things.md'), 'things')
  const runtime = {
    getRuntimeId: () => 'runtime-test',
    renameFileExplorerPath: async (_worktree: string, from: string, to: string) => {
      await renameLocalPathSerializedByDestination(join(root, from), join(root, to))
      return { ok: true }
    }
  }
  const dispatcher = new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: files.rename reaches only renameFileExplorerPath.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: FILE_MUTATION_METHODS
  })

  const response = await dispatcher.dispatch({
    id: 'rename',
    authToken: 'test',
    method: 'files.rename',
    params: { worktree: 'id:wt', oldRelativePath: 'notes.md', newRelativePath: 'things.md' }
  })

  expect(response).toMatchObject({
    ok: false,
    error: {
      code: FILE_WRITE_REFUSED_CODE,
      message: "A file or folder named 'things.md' already exists in this location"
    }
  })
  expect(await readFile(join(root, 'things.md'), 'utf8')).toBe('things')
})
