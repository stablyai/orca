import { describe, expect, it } from 'vitest'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  LEAF_A,
  PTY_A,
  REPO,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../../terminal/layout/main-owned-workspace-runtime-fixture'

describe('placement during a main-owned terminal close', () => {
  it('leaves a replacement running when its PTY id is reused during a phone close', async () => {
    const { runtime, handleOf, session, ptyRecord, stopped } = await setupMainOwnedWorkspace()
    const { host, records, tabClose } = runtime.parts
    const pty = ptyRecord(PTY_A)!
    records.terminalIdentity.setPtyIncarnationId(pty, 'original')
    host.store!.onWorkspaceSessionWritten(() => {
      if (!session().tabsByWorktree[WORKTREE_ID]?.length) {
        records.terminalIdentity.setPtyIncarnationId(pty, 'replacement')
      }
    })

    await tabClose.closeMobileSessionTab(`id:${WORKTREE_ID}`, TAB_ID, {
      person: 'owner',
      expectedTerminalHandle: handleOf(PTY_A)
    })

    expect(pty.incarnationId).toBe('replacement')
    expect(stopped).toEqual([])
  })

  it.each(['refused stop', 'replacement incarnation'])(
    'keeps the closing PTY out of layout during a %s',
    async (outcome) => {
      const { runtime, session, handleOf } = await setupMainOwnedWorkspace({
        canRecoverPersistentLocalPtys: () => true
      })
      let incarnationId = 'worker-pty-incarnation'
      runtime.parts.registry.registerPty(PTY_A, WORKTREE_ID, null, {
        tabId: TAB_ID,
        leafId: LEAF_A,
        incarnationId
      })
      Object.assign(runtime.parts.catalog, {
        getResolvedWorktreeMap: async () =>
          new Map([[WORKTREE_ID, { id: WORKTREE_ID, path: REPO.path }]])
      })
      const stopStarted = Promise.withResolvers<void>()
      const stopResult = Promise.withResolvers<boolean>()
      runtime.setPtyController({
        write: () => true,
        kill: () => false,
        getForegroundProcess: async () => null,
        listProcesses: async () => [
          {
            id: PTY_A,
            incarnationId,
            worktreeId: WORKTREE_ID,
            paneKey: makePaneKey(TAB_ID, LEAF_A),
            cwd: REPO.path,
            title: 'Worker'
          }
        ],
        stopAndWait: () => {
          stopStarted.resolve()
          return stopResult.promise
        }
      })

      const close = runtime.parts.tabClose.closeTerminal(handleOf(PTY_A))
      try {
        await Promise.race([stopStarted.promise, close])
        const placement = await runtime.parts.queries.placeUnshownLiveTerminals(WORKTREE_ID)
        expect(placement.placed).toEqual([])
        expect(session().tabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
        if (outcome === 'replacement incarnation') {
          incarnationId = 'replacement-incarnation'
          expect(
            (await runtime.parts.queries.placeUnshownLiveTerminals(WORKTREE_ID)).placed
          ).toEqual([PTY_A])
        }
      } finally {
        stopResult.resolve(false)
        await close
      }

      if (outcome === 'refused stop') {
        expect((await runtime.parts.queries.placeUnshownLiveTerminals(WORKTREE_ID)).placed).toEqual(
          [PTY_A]
        )
      }
    }
  )
})
