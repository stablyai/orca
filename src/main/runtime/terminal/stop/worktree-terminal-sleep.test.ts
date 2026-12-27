import { expect, it } from 'vitest'
import { setupTerminals } from '../layout/orca-runtime-layout-owner-start-fixture'

const FIRST = 'repo-1::/workspace-a'
const SECOND = 'repo-1::/workspace-b'
const TERMINALS_EACH = 3

it('verifies a slept workspace although terminals of another one exit during each listing', async () => {
  const { runtime, terminals } = await setupTerminals(TERMINALS_EACH, undefined, [FIRST, SECOND])
  const live = new Map(
    terminals.map(({ ptyId }, index) => [ptyId!, index < TERMINALS_EACH ? FIRST : SECOND])
  )
  const stopsOfSecond: (() => Promise<void>)[] = []
  let firstStopped = 0
  let requested = 0
  let allRequested = (): void => {}
  const everyStopRequested = new Promise<void>((resolve) => (allRequested = resolve))
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    listProcesses: async () => {
      const listed = [...live].map(([id, worktreeId]) => ({ id, worktreeId, cwd: '', title: '' }))
      if (firstStopped === TERMINALS_EACH) {
        await stopsOfSecond.shift()?.()
      }
      return listed
    },
    stopAndWait: async (ptyId: string) => {
      const exit = async (): Promise<void> => {
        live.delete(ptyId)
        await runtime.parts.exits.onPtyExit(ptyId, 0)
      }
      const ofFirst = live.get(ptyId) === FIRST
      const stopped = ofFirst
        ? null
        : new Promise<void>((resolve) => stopsOfSecond.push(() => exit().then(resolve)))
      requested += 1
      if (requested === terminals.length) {
        allRequested()
      }
      await everyStopRequested
      if (ofFirst) {
        await exit()
        firstStopped += 1
      }
      await stopped
      return true
    }
  })

  const first = runtime.parts.stops.sleepTerminalsForWorktree(`id:${FIRST}`).finally(async () => {
    await Promise.all(stopsOfSecond.splice(0).map((stop) => stop()))
  })
  const slept = await Promise.all([
    first,
    runtime.parts.stops.sleepTerminalsForWorktree(`id:${SECOND}`)
  ])

  expect(slept).toMatchObject([{ postStopVerified: true }, { postStopVerified: true }])
})
