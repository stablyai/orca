import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileExplorerTreeRefreshOutcome } from '../tree/file-explorer-types'
import {
  createFileExplorerCoverageDebtController,
  createFileExplorerCoverageDebtLedger,
  type FileExplorerCoverageDebtLedger
} from './file-explorer-coverage-debt'
import { createFileExplorerWatchRefreshScheduler } from './file-explorer-watch-refresh-scheduler'

function controller(
  ledger: FileExplorerCoverageDebtLedger,
  session: { current: number },
  watchKey = 'W1'
) {
  return createFileExplorerCoverageDebtController({
    ledger,
    watchKey,
    getLoadSession: () => session.current,
    hasUnverifiedRestore: () => false
  })
}

describe('coverage debt controller', () => {
  it('recovers without another filesystem event, with one retry and no stacking', () => {
    const session = { current: 1 }
    const debt = controller(createFileExplorerCoverageDebtLedger(), session)
    debt.record()

    expect(debt.consume(true)).toBe(true)
    expect(debt.consume(true)).toBe(false)
    expect(debt.settle('superseded', 1, true, debt.waveToken())).toBe(true)
    expect(debt.settle('superseded', 1, true, debt.waveToken())).toBe(false)
    expect(debt.consume(true)).toBe(true)
    expect(debt.settle('refreshed', 1, true, debt.waveToken())).toBe(false)
    expect(debt.has()).toBe(false)
  })

  it('clears the in-flight guard on a fenced or dropped settle without retrying', () => {
    const debt = controller(createFileExplorerCoverageDebtLedger(), { current: 1 })
    debt.record()
    expect(debt.consume(true)).toBe(true)
    expect(debt.settle('superseded', 1, false, debt.waveToken())).toBe(false)
    expect(debt.consume(true)).toBe(true)
    expect(debt.settle('dropped', 1, false, debt.waveToken())).toBe(false)
    expect(debt.consume(true)).toBe(true)
  })

  it('keeps a debt to the host-qualified watch that recorded it', () => {
    const ledger = createFileExplorerCoverageDebtLedger()
    const session = { current: 1 }
    controller(ledger, session, '["W1","/r","env-1",null]').record()

    const otherHost = controller(ledger, session, '["W1","/r",null,"ssh-1"]')
    expect(otherHost.has()).toBe(false)
    expect(otherHost.consume(true)).toBe(false)
    expect(controller(ledger, session, '["W1","/r","env-1",null]').consume(true)).toBe(true)
  })

  it('drops debt recorded in an older load session', () => {
    const session = { current: 1 }
    const debt = controller(createFileExplorerCoverageDebtLedger(), session)
    debt.record()
    session.current = 2
    expect(debt.has()).toBe(false)
  })
})

describe('coverage debt across scheduler waves', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function setup(session = { current: 1 }) {
    const ledger = createFileExplorerCoverageDebtLedger()
    const debt = controller(ledger, session)
    const held: ((outcome: FileExplorerTreeRefreshOutcome) => void)[] = []
    const scheduler = createFileExplorerWatchRefreshScheduler({
      refreshTree: () =>
        new Promise<FileExplorerTreeRefreshOutcome>((resolve) => held.push(resolve)),
      refreshDir: async () => {},
      isCoveredByFullRefresh: () => false,
      dirConcurrency: 1,
      getLoadSession: () => session.current,
      isAdmissible: () => true,
      getWaveToken: debt.waveToken,
      onFullRefreshSettled: (outcome, settledSession, admissible, waveToken) => {
        if (debt.settle(outcome, settledSession, admissible, waveToken)) {
          scheduler.requestFullRefresh()
        }
      }
    })
    const recordAndConsume = (): void => {
      debt.record()
      if (debt.consume(true)) {
        scheduler.requestFullRefresh()
      }
    }
    return { ledger, debt, held, scheduler, recordAndConsume }
  }

  it('an unrelated wave started before the debt neither clears it nor its in-flight request', async () => {
    const { debt, held, scheduler, recordAndConsume } = setup()
    scheduler.requestFullRefresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(held).toHaveLength(1)

    recordAndConsume()
    held[0]('refreshed')
    await vi.advanceTimersByTimeAsync(0)

    expect(debt.has()).toBe(true)
    expect(debt.consume(true)).toBe(false)
    expect(held).toHaveLength(2)
    held[1]('refreshed')
    await vi.advanceTimersByTimeAsync(0)
    expect(debt.has()).toBe(false)
  })

  it('keeps the debt for the next watch effect when the scheduler is cancelled', async () => {
    const session = { current: 1 }
    const { ledger, debt, held, scheduler, recordAndConsume } = setup(session)
    scheduler.requestFullRefresh()
    await vi.advanceTimersByTimeAsync(0)
    recordAndConsume()

    scheduler.cancel()
    held[0]('refreshed')
    await vi.advanceTimersByTimeAsync(0)
    debt.dispose()

    expect(held).toHaveLength(1)
    expect(controller(ledger, session).consume(true)).toBe(true)
  })

  it('does not leave the debt request stuck when a newer session supersedes it', async () => {
    const session = { current: 1 }
    const { debt, held, scheduler, recordAndConsume } = setup(session)
    scheduler.requestFullRefresh()
    await vi.advanceTimersByTimeAsync(0)
    recordAndConsume()

    session.current = 2
    held[0]('superseded')
    await vi.advanceTimersByTimeAsync(0)

    expect(held).toHaveLength(1)
    expect(debt.has()).toBe(false)
    debt.record()
    expect(debt.consume(true)).toBe(true)
  })

  it('lets a newer session request its refresh while an older request is still pending', async () => {
    const session = { current: 1 }
    const { debt, held, scheduler, recordAndConsume } = setup(session)
    scheduler.requestFullRefresh()
    await vi.advanceTimersByTimeAsync(0)
    recordAndConsume()

    session.current = 2
    debt.record()
    expect(debt.consume(true)).toBe(true)
    scheduler.requestFullRefresh()
    held[0]('superseded')
    await vi.advanceTimersByTimeAsync(0)

    expect(held).toHaveLength(2)
    held[1]('refreshed')
    await vi.advanceTimersByTimeAsync(0)
    expect(debt.has()).toBe(false)
  })
})
