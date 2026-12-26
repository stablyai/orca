import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { addLocalRepoFromPath } from '../../ipc/repos/local-repo-registration'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { REPO_METHODS } from '../../runtime/rpc/methods/projects/repo'
import { isRepoHidden } from '../../../shared/project/catalog/hidden-projects'

let sandbox: string

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true, maxRetries: 3 })
})

it.each(['desktop', 'runtime'])(
  'only an add by hand lists a project, and no add hides a listed one (%s)',
  async (entryPoint) => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-hidden-add-')))
    const path = join(sandbox, 'api')
    await mkdir(path)
    await gitExecFileAsync(['init'], { cwd: path })
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const dispatcher = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: REPO_METHODS
    })
    const addAndReadHidden = async (hidden?: boolean): Promise<boolean[]> => {
      if (entryPoint === 'desktop') {
        await addLocalRepoFromPath(store, path, 'git', undefined, { hidden })
      } else {
        const params = { path, kind: 'git', hidden }
        await dispatcher.dispatch({ id: '1', authToken: 'test', method: 'repo.add', params })
      }
      return store.getRepos().map(isRepoHidden)
    }

    expect(await addAndReadHidden(true)).toEqual([true])
    expect(await addAndReadHidden()).toEqual([false])
    expect(await addAndReadHidden(true)).toEqual([false])
  }
)
