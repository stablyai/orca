import { describe, expect, it } from 'vitest'
import { DesktopBrowserBridgeManager } from './desktop-browser-bridge-manager'

type Candidate = { environmentId: string; targetId: string; hostLabel: string }

const candidate = (environmentId: string): Candidate => ({
  environmentId,
  targetId: `target-${environmentId}`,
  hostLabel: environmentId
})

function bridge(options: {
  listCandidates: () => Candidate[] | Promise<Candidate[]>
  closeSubscription?: (environmentId: string) => void
}) {
  const supportChecks: string[] = []
  const subscribed: string[] = []
  const manager = new DesktopBrowserBridgeManager({
    listCandidates: options.listCandidates as never,
    supportsBridge: async (environmentId) => {
      supportChecks.push(environmentId)
      return true
    },
    subscribe: (environmentId) => async () => {
      subscribed.push(environmentId)
      return { close: () => options.closeSubscription?.(environmentId) } as never
    },
    execute: () => new Promise(() => {}),
    log: () => {}
  })
  return { manager, supportChecks, subscribed }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('detaching removed servers from the desktop browser bridge', () => {
  it('detaches the rest when one close throws, and a retry finishes the one that failed', async () => {
    const closed: string[] = []
    let failFirstClose = true
    const { manager, subscribed } = bridge({
      listCandidates: () => [candidate('a'), candidate('b')],
      closeSubscription: (environmentId) => {
        closed.push(environmentId)
        if (environmentId === 'a' && failFirstClose) {
          failFirstClose = false
          throw new Error('subscription close failed')
        }
      }
    })
    manager.reconcile()
    await settle()
    expect(subscribed).toEqual(['a', 'b'])

    expect(() => manager.detachEnvironments(new Set(['a', 'b']))).toThrow(
      'subscription close failed'
    )
    expect(closed).toEqual(['a', 'b'])

    manager.detachEnvironments(new Set(['a']))
    expect(closed).toEqual(['a', 'b', 'a'])
    manager.dispose()
  })

  it('never attaches a removed server from a listing taken before its removal', async () => {
    let finishListing = (_candidates: Candidate[]): void => {}
    const { manager, supportChecks } = bridge({
      listCandidates: () => new Promise((resolve) => (finishListing = resolve))
    })
    manager.reconcile()

    manager.detachEnvironments(new Set(['removed']))
    finishListing([candidate('removed'), candidate('kept')])
    await settle()

    expect(supportChecks).toEqual(['kept'])
    manager.dispose()
  })
})
