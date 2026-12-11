import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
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

it.skipIf(process.platform === 'win32')('rejects a FIFO without waiting for a writer', async () => {
  invalidateAuthorizedRootsCache()
  base = await realpath(await mkdtemp(join(tmpdir(), 'orca-runtime-fifo-')))
  const root = join(base, 'project')
  await mkdir(root)
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })
  execFileSync('mkfifo', [join(root, 'events.log')])
  const store = partialRuntimeStore({
    getSettings: () => ({ floatingTerminalCwd: root, floatingTerminalTrustedCwds: [root] })
  })
  const reads = new RuntimeFileReads({
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads use only the worktree id and path.
      worktree: { id: 'wt', path: root } as ResolvedRuntimeFileWorktree,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })

  await expect(reads.readMobileFile('id:wt', 'events.log')).rejects.toThrow('Not a regular file')
  await expect(reads.readFileExplorerPreview('id:wt', 'events.log')).rejects.toThrow(
    'Expected a regular file'
  )
})
