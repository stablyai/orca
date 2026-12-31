import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { RuntimeFileReads } from './file-reads'
import type { ResolvedRuntimeFileWorktree } from './file-target'

let base: string

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

it('reads a project SVG as a chat image and still refuses other project files', async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-chat-image-svg-')))
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })
  invalidateAuthorizedRootsCache()
  const store = partialRuntimeStore({
    getRepos: () => [
      { id: 'repo', path: base, displayName: 'repo', badgeColor: '#000', addedAt: 0 }
    ],
    getSettings: () => ({ floatingTerminalCwd: base, floatingTerminalTrustedCwds: [base] })
  })
  const reads = new RuntimeFileReads({
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat image reads use only the worktree id and path.
      worktree: { id: 'wt', path: base } as ResolvedRuntimeFileWorktree,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect/></svg>'
  const svgPath = join(base, 'diagram.svg')
  await writeFile(svgPath, svg)
  await expect(reads.readChatImagePreview('id:wt', svgPath)).resolves.toMatchObject({
    isImage: true,
    mimeType: 'image/svg+xml',
    content: Buffer.from(svg).toString('base64')
  })

  const notesPath = join(base, 'notes.txt')
  await writeFile(notesPath, 'plain text')
  await expect(reads.readChatImagePreview('id:wt', notesPath)).rejects.toThrow('not_an_image')
})
