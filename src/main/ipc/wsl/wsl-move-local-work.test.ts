import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { Store } from '../../persistence/loading-store/store'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { recordWslMoveOwedHostAbort } from '../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-owed-host-aborts'
import {
  fakePorts,
  stateOf
} from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator.test-support'
import { WslMoveOrchestrator } from '../../persistence/moving-wsl-projects/wsl-move-orchestrator'
import { seedWslMappedDriveAnswers } from '../../wsl/filesystem/wsl-mapped-drive-last-known'
import { mayHaveLocalWslMoveWork } from './wsl-move-local-work'

// Windows' own answer: the seeded drives are current.
vi.mock('../../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  reverifyWslMappedDriveLetters: async () => {}
}))
vi.mock('../../workspaces/execution-host/project-runtime-git-options', () => ({
  getWorktreeMirrorDistro: () => undefined
}))

const repoAt = (path: string, id = 'repo-1'): Repo => ({
  id,
  path,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0
})

describe("Orca's own move of a distro", () => {
  const platform = process.platform
  let userDataPath: string
  let repos: Repo[]

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-local-work-'))
    repos = []
    seedWslMappedDriveAnswers([
      { letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu', at: 1, lookup: 'read' },
      { letter: 'D', share: null, at: 1, lookup: 'read' }
    ])
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    rmSync(userDataPath, { recursive: true, force: true })
  })

  async function connect(orchestrated = orchestrate()) {
    vi.clearAllMocks()
    await orchestrated.orchestrator.trigger('Ubuntu', 'connect')
    return {
      host: vi.mocked(orchestrated.ports.prepareHost).mock.calls.length,
      window: vi.mocked(orchestrated.ports.preview).mock.calls.length
    }
  }

  function orchestrate() {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only the catalog.
    const store = {
      getRepos: () => repos,
      getFolderWorkspaces: () => [],
      getProjectGroups: () => []
    } as unknown as Store
    const ports = fakePorts({
      mayHaveWork: (distro) => mayHaveLocalWslMoveWork(store, userDataPath, distro)
    })
    return { ports, orchestrator: new WslMoveOrchestrator(ports) }
  }

  it('contacts neither host nor window without a project here, and still does once one is added', async () => {
    repos = [
      repoAt('D:\\code\\app'),
      repoAt('\\\\wsl.localhost\\Debian\\home\\me\\other', 'repo-2')
    ]
    const orchestrated = orchestrate()
    expect(await connect(orchestrated)).toEqual({ host: 0, window: 0 })
    expect(stateOf(orchestrated.orchestrator, 'Ubuntu')).toEqual({ kind: 'idle' })

    repos = [...repos, repoAt('\\\\wsl.localhost\\Ubuntu\\home\\me\\new', 'repo-3')]
    expect(await connect(orchestrated)).toEqual({ host: 1, window: 1 })
  })

  it('contacts them for a project on a mapped drive', async () => {
    repos = [repoAt('Z:\\home\\me\\app')]
    expect(await connect()).toEqual({ host: 1, window: 1 })
  })

  it('contacts them for a drive Windows never answered for', async () => {
    repos = [repoAt('Q:\\home\\me\\app')]
    expect(await connect()).toEqual({ host: 1, window: 1 })
  })

  it('contacts them for a project it would only refuse, so its reason is shown', async () => {
    const app = repoAt('\\\\wsl.localhost\\Ubuntu\\home\\me\\app')
    repos = [{ ...app, worktreeBasePath: 'D:\\worktrees' }]
    expect(await connect()).toEqual({ host: 1, window: 1 })
    repos = [{ ...app, importedExternalWorktreePaths: ['\\\\wsl.localhost\\Ubuntu\\mnt\\c\\tree'] }]
    expect(await connect()).toEqual({ host: 1, window: 1 })
  })

  // Nothing ever moves there, so Orca would install a host in the distro for nothing.
  it('leaves a distro alone whose only projects are on a Windows drive', async () => {
    repos = [repoAt('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\app'), repoAt('Z:\\mnt\\d\\app', 'repo-2')]
    expect(await connect()).toEqual({ host: 0, window: 0 })
    const byUser = orchestrate()
    await byUser.orchestrator.trigger('Ubuntu', 'user')
    expect(byUser.ports.preview).toHaveBeenCalledOnce()

    repos = [...repos, repoAt('\\\\wsl.localhost\\Ubuntu\\home\\me\\app', 'repo-3')]
    expect(await connect()).toEqual({ host: 1, window: 1 })
  })

  it('contacts them when the check itself fails', async () => {
    const orchestrated = orchestrate()
    orchestrated.ports.mayHaveWork = async () => {
      throw new Error('journal unreadable')
    }
    expect(await connect(orchestrated)).toEqual({ host: 1, window: 1 })
  })

  it('leaves a moved project alone, but not one added after the move', async () => {
    seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('move-1', 'retained'))
    repos = [repoAt('\\\\wsl.localhost\\Ubuntu\\home\\me\\app')]
    expect(await connect()).toEqual({ host: 0, window: 0 })

    repos = [...repos, repoAt('\\\\wsl.localhost\\Ubuntu\\home\\me\\later', 'repo-later')]
    expect(await connect()).toEqual({ host: 1, window: 1 })
  })

  it('never skips a move still to finish or a clean-up its host is owed', async () => {
    const cutover = wslMoveCutoverFixture('move-1', 'destination-committed')
    recordWslMoveOwedHostAbort(userDataPath, cutover)
    expect(await connect()).toEqual({ host: 1, window: 1 })

    rmSync(userDataPath, { recursive: true, force: true })
    seedWslMoveCutover(userDataPath, cutover)
    expect(await connect()).toEqual({ host: 1, window: 1 })
  })

  it("always looks for the user's own move", async () => {
    const { ports, orchestrator } = orchestrate()
    await orchestrator.trigger('Ubuntu', 'user')
    expect(ports.preview).toHaveBeenCalledOnce()
  })
})
