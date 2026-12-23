import { defineFixture } from '../../component-fixtures/component-fixture'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { QuiboAppSecrets } from './QuiboAppSecrets'

const gitRemoteIdentity = {
  canonicalKey: 'git.example.com/acme/shop',
  remoteName: 'origin',
  remoteUrl: 'https://git.example.com/acme/shop.git'
}
const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: '/work/shop',
  displayName: 'shop',
  badgeColor: '#737373',
  addedAt: 0,
  gitRemoteIdentity,
  ...extra
})
const REMOTE = repo('remote', { executionHostId: 'runtime:build-mini' })

const ANSWERS: Record<string, unknown> = {
  'status.get': { runtimeProtocolVersion: 3, minCompatibleRuntimeClientVersion: 2 },
  'repo.hooksCheck': { status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false },
  'project.listSecretBindings': { bindings: [] }
}

/** The app is on two computers and the page shows the second one's repository. */
const twoComputers = (width: number) =>
  defineFixture({
    width,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page reads only these fields
    store: {
      repos: [repo('local'), REMOTE],
      runtimeEnvironments: [{ id: 'build-mini', name: 'build-mini' }]
    } as unknown as Partial<AppState>,
    setup: () => {
      const { runtimeEnvironments } = window.api
      Object.assign(window.api, {
        runtimeEnvironments: {
          ...runtimeEnvironments,
          call: async ({ method }: { method: string }) => ({ ok: true, result: ANSWERS[method] })
        }
      })
    },
    render: () => <QuiboAppSecrets repo={REMOTE} orgName={null} computer="build mini" />
  })

export const secondComputer = twoComputers(760)
export const secondComputerNarrow = twoComputers(400)
