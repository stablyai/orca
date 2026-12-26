import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  applyWslMoveAutomationStatesHere,
  type WslMoveHostAutomationPorts
} from '../cutover-recovery/wsl-move-undo-host-automations'
import {
  listWslMoveDesktopRewriteStores,
  resetWslMoveDesktopRewriteStoresForTests,
  type WslMoveDesktopRewriteContext
} from './wsl-move-desktop-rewrite-stores'
import {
  disableLocalAutomationsOfEarlierWslMoves,
  registerWslMoveLocalAutomationsStore
} from './wsl-move-local-automations-rewrite'

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-local-automations-'))
})
afterEach(() => {
  resetWslMoveDesktopRewriteStoresForTests()
  rmSync(userDataPath, { recursive: true, force: true })
})

const profile = () => ({
  parts: { automations: { disableAutomations: vi.fn(() => 1) } },
  flushPendingOrThrowAsync: async () => {}
})

function seed(phase: WslMoveCutover['phase'], rewrittenStores: string[] = []): void {
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture('move-1', phase, {
      automationsToReenable: ['auto-1', 'auto-2'],
      rewrittenStores
    })
  )
}

describe('the local copies of moved automations', () => {
  it('turn off after commit, so only the host copy reads as live', async () => {
    seed('destination-committed')
    const local = profile()
    registerWslMoveLocalAutomationsStore(local, userDataPath)
    const store = listWslMoveDesktopRewriteStores()[0]
    if (store?.side !== 'main') {
      throw new Error('expected a main-side store')
    }
    const cutover = wslMoveCutoverFixture('move-1', 'destination-committed')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store reads only the cutover.
    await store.run({ cutover } as unknown as WslMoveDesktopRewriteContext)
    expect(local.parts.automations.disableAutomations).toHaveBeenCalledWith(
      new Set(['auto-1', 'auto-2'])
    )
  })

  it('turn off at startup for every earlier move, past one that fails', async () => {
    seed('client-rewritten')
    seedWslMoveCutover(
      userDataPath,
      wslMoveCutoverFixture(
        'move-2',
        'client-rewritten',
        { automationsToReenable: ['auto-3'] },
        { repoIds: ['repo-2'] },
        undefined,
        'Debian'
      )
    )
    const local = profile()
    local.parts.automations.disableAutomations.mockImplementationOnce(() => {
      throw new Error('profile write failed')
    })
    await expect(disableLocalAutomationsOfEarlierWslMoves(userDataPath, local)).resolves.toBe(
      undefined
    )
    expect(local.parts.automations.disableAutomations).toHaveBeenCalledTimes(2)
  })

  it('reverts local writes and rejects when flushing local automations fails', async () => {
    const here = new Map([
      ['auto-1', false],
      ['auto-2', false]
    ])
    let flushes = 0
    const ports: WslMoveHostAutomationPorts = {
      listHere: () => [...here].map(([id, enabled]) => ({ id, enabled })),
      setHere: (updates) => {
        for (const { id, enabled } of updates) {
          here.set(id, enabled)
        }
        return { applied: [...updates] }
      },
      advanceHere: () => {},
      flushHere: async () => {
        flushes += 1
        if (flushes === 1) {
          throw new Error('disk full')
        }
      }
    }
    await expect(applyWslMoveAutomationStatesHere(ports, { 'auto-1': true })).rejects.toThrow(
      'disk full'
    )
    expect(Object.fromEntries(here)).toEqual({ 'auto-1': false, 'auto-2': false })
  })
})
