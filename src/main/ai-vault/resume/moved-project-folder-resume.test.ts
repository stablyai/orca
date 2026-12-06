import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { listFolderWorkspaces } from '../../ipc/worktrees/listing/folder-workspace-catalog'
import { AI_VAULT_METHODS } from '../../runtime/rpc/methods/history/ai-vault'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import {
  aiVaultSessionAfterResumePreparation,
  aiVaultTerminalResumeRequest,
  aiVaultTerminalResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { buildAiVaultLocalResumeStartup } from '../../../shared/ai-vault/resume/ai-vault-resume-startup'

const resumeReply = z.object({
  useRealCodexHome: z.boolean(),
  movedProjectFolders: z
    .array(z.object({ path: z.string(), priorWorktreeIds: z.array(z.string()) }))
    .optional()
})

let sandbox: string

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

function historyResume(runtime: OrcaRuntimeService) {
  const dispatcher = new RpcDispatcher({ runtime, methods: AI_VAULT_METHODS })
  return async (cwd: string, executionHostId: 'local' | 'ssh:box' = 'local') => {
    const session = {
      agent: 'claude' as const,
      sessionId: 's-1',
      cwd,
      codexHome: null,
      filePath: join(sandbox, 's-1.jsonl'),
      executionHostId
    }
    const request = aiVaultTerminalResumeRequest(session)
    const response = await dispatcher.dispatch({
      id: 'prepare',
      authToken: 'token',
      method: 'aiVault.prepareSessionResume',
      params: {
        agent: request.agent,
        sessionId: request.sessionId,
        filePath: request.filePath,
        codexHome: request.codexHome
      }
    })
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    const result = aiVaultTerminalResumeResult(session, resumeReply.parse(response.result))
    return buildAiVaultLocalResumeStartup({
      session: aiVaultSessionAfterResumePreparation(session, result),
      host: { platform: 'linux', liveShell: 'posix', codexHome: null },
      embedCwd: false,
      settings: null
    }).cwd
  }
}

it('resumes a history session in a moved folder project, and leaves existing folders alone', async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-history-move-')))
  const oldPath = join(sandbox, 'proj')
  const newPath = join(sandbox, 'moved')
  const sibling = join(sandbox, 'project')
  await mkdir(oldPath)
  const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
  const runtime = new OrcaRuntimeService(store)
  const repo = makeRepo({ id: 'r1', kind: 'folder', path: oldPath })
  store.addRepo(repo)
  listFolderWorkspaces(store, repo)
  await rename(oldPath, newPath)
  await runtime.updateProjectHostSetup({ setupId: 'r1', updates: { path: newPath } })

  const resume = historyResume(runtime)
  expect(await resume(oldPath)).toBe(newPath)
  expect(await resume(join(oldPath, 'src'))).toBe(join(newPath, 'src'))
  expect(await resume(sibling)).toBe(sibling)
  expect(await resume(oldPath, 'ssh:box')).toBe(oldPath)
  // A new folder at the old path is its own place again.
  await mkdir(join(oldPath, 'src'), { recursive: true })
  expect(await resume(join(oldPath, 'src'))).toBe(join(oldPath, 'src'))
})

it.each([
  ['first', ['r1', 'r2']],
  ['last', ['r2', 'r1']]
])(
  'keeps the recorded folder when two projects left it, with the earlier one listed %s',
  async (_position, order) => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-history-move-')))
    const shared = join(sandbox, 'proj')
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const runtime = new OrcaRuntimeService(store)
    const resume = historyResume(runtime)
    const move = async (id: string, from: string, to: string) => {
      await rename(from, to)
      await runtime.updateProjectHostSetup({ setupId: id, updates: { path: to } })
    }
    const addAndMove = async (id: string, to: string) => {
      await mkdir(shared)
      const repo = makeRepo({ id, kind: 'folder', path: shared })
      store.addRepo(repo)
      listFolderWorkspaces(store, repo)
      await move(id, shared, to)
    }
    const first = join(sandbox, 'first')
    const second = join(sandbox, 'second')

    await addAndMove('r1', first)
    expect(await resume(shared)).toBe(first)

    await addAndMove('r2', second)
    store.reorderRepos(order)
    expect(store.getRepos().map((repo) => repo.id)).toEqual(order)
    expect(await resume(shared)).toBe(shared)
    expect(await resume(join(shared, 'src'))).toBe(join(shared, 'src'))

    const secondAgain = join(sandbox, 'second-again')
    await move('r2', second, secondAgain)
    expect(await resume(second)).toBe(secondAgain)
    expect(await resume(shared)).toBe(shared)
  }
)
