import { beforeEach, expect, it, vi } from 'vitest'
import type { GitStatusEntry } from '../../../../shared/git/status/git-status-types'
import type * as StatusRead from '../status/status-read'
import { getSubmoduleStatus } from './submodule-status'

const git = vi.hoisted(() => ({
  exec: vi.fn(),
  status: vi.fn()
}))
vi.mock('../../command-runner/git-exec-file', () => ({ gitExecFileAsync: git.exec }))
vi.mock('../status/status-read', async (importOriginal) => ({
  ...(await importOriginal<typeof StatusRead>()),
  getStatus: git.status
}))
vi.mock('./submodule-gitlink-oid', () => ({
  readGitlinkOidFromIndex: async () => 'a'.repeat(40),
  readGitlinkOidFromTree: async () => 'c'.repeat(40),
  readWorkingSubmoduleHead: async () => 'b'.repeat(40)
}))

const innerEdit: GitStatusEntry = { path: 'src/a.ts', status: 'modified', area: 'unstaged' }

beforeEach(() => {
  git.exec.mockReset()
  git.status.mockResolvedValue({ entries: [innerEdit], conflictOperation: 'unknown' })
})

it('reports an undiffable moved gitlink range instead of hiding it as no changes', async () => {
  git.exec.mockRejectedValue(
    Object.assign(new Error('Command failed'), { stderr: `fatal: bad object ${'a'.repeat(40)}\n` })
  )
  await expect(getSubmoduleStatus('/repo', 'modules/widget')).resolves.toMatchObject({
    entries: [innerEdit],
    readError: `fatal: bad object ${'a'.repeat(40)}`
  })
  await expect(
    getSubmoduleStatus('/repo', 'modules/widget', { staged: true })
  ).resolves.toMatchObject({ entries: [], readError: `fatal: bad object ${'a'.repeat(40)}` })
})
