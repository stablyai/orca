import { beforeEach, expect, it, vi } from 'vitest'
import type { WslHostAddResult } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { WslHostAdds } from './wsl-host-adds'
import { addOrKeepWslHost, type WslHostAddRequest } from './wsl-host-registration'

vi.mock(import('./wsl-host-registration'), async (importOriginal) => ({
  ...(await importOriginal()),
  addOrKeepWslHost: vi.fn()
}))

const refused: WslHostAddResult = { ok: false, kind: 'failed', message: 'leftover files' }
const added: WslHostAddResult = { ok: true, environmentId: 'wsl-ubuntu' }

function createAdds(): WslHostAdds {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the mocked registration reads the context.
  return new WslHostAdds({} as ConstructorParameters<typeof WslHostAdds>[0])
}

beforeEach(() => vi.mocked(addOrKeepWslHost).mockReset())

it.each<[string, WslHostAddRequest]>([
  ['set aside leftover files', { distro: 'Ubuntu', setAsideLeftovers: true }],
  ['start the distro', { distro: 'Ubuntu', startIfStopped: true }]
])("runs an Add the user agreed to %s for after another window's plain Add", async (_, args) => {
  vi.mocked(addOrKeepWslHost).mockResolvedValueOnce(refused).mockResolvedValueOnce(added)
  const adds = createAdds()

  const plain = adds.add({ distro: 'Ubuntu' })
  const agreed = adds.add(args)

  expect(await plain).toEqual(refused)
  expect(await agreed).toEqual(added)
  expect(vi.mocked(addOrKeepWslHost).mock.calls.map(([, request]) => request)).toEqual([
    { distro: 'Ubuntu' },
    args
  ])
})
