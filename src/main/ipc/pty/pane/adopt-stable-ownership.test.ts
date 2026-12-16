import { expect, it } from 'vitest'
import { adoptStablePane } from './adopt-stable'
import { reservePaneSpawn, resolvePaneSpawnReservation } from './spawn-reservation'
import { resolveEarlyPaneSpawnReservationKey } from './spawn-pane-coordinates'
import { runPtyIpcSpawn } from '../ipc/spawn-run'
import type { AdoptStablePaneArgs, PtySpawnIpcDeps } from '../ipc/spawn-types'

it('does not return a joined snapshot after the sender loses the terminal', async () => {
  const request = {
    tabId: 'tab-1',
    leafId: '11111111-1111-4111-8111-111111111111',
    sessionId: 'owned',
    attachOnlyView: true,
    cols: 80,
    rows: 24
  }
  const key = resolveEarlyPaneSpawnReservationKey(request)!
  const pending = reservePaneSpawn(key)
  const joined = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reservation join never prepares a provider spawn.
  const deps = {
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => undefined,
    adoptStablePane: (args: AdoptStablePaneArgs) => {
      joined.resolve()
      return adoptStablePane(undefined, undefined, args)
    }
  } as unknown as PtySpawnIpcDeps
  let held = true
  const result = runPtyIpcSpawn(deps, request, undefined, (id) => held && id === 'owned')
  await Promise.race([joined.promise, result])
  held = false
  resolvePaneSpawnReservation(key, pending, { id: 'owned', snapshot: 'private' })
  await expect(result).rejects.toThrow('terminal_pane_owner_changed')
})
