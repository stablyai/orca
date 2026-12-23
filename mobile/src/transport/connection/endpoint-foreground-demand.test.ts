import { describe, expect, it } from 'vitest'
import { startEndpointForegroundDemand } from './endpoint-foreground-demand'

function harness(initialState: string) {
  const appListeners = new Set<(state: string) => void>()
  const keepAliveListeners = new Set<() => void>()
  const applied: { foreground: boolean; fromBackground: boolean }[] = []
  let keepAlive = false
  const stop = startEndpointForegroundDemand({
    appState: {
      currentState: initialState,
      addEventListener: (_type, listener) => {
        appListeners.add(listener)
        return {
          remove: () => {
            appListeners.delete(listener)
          }
        }
      }
    },
    isKeepAliveActive: () => keepAlive,
    subscribeKeepAlive: (listener) => {
      keepAliveListeners.add(listener)
      return () => {
        keepAliveListeners.delete(listener)
      }
    },
    apply: (foreground, fromBackground) => {
      applied.push({ foreground, fromBackground })
    }
  })
  return {
    applied,
    stop,
    appListeners,
    keepAliveListeners,
    setAppState: (state: string) => {
      for (const listener of appListeners) {
        listener(state)
      }
    },
    setKeepAlive: (next: boolean) => {
      keepAlive = next
      for (const listener of keepAliveListeners) {
        listener()
      }
    }
  }
}

describe('startEndpointForegroundDemand', () => {
  it('applies the initial state once', () => {
    expect(harness('active').applied).toEqual([{ foreground: true, fromBackground: false }])
    expect(harness('background').applied).toEqual([{ foreground: false, fromBackground: false }])
  })

  it('follows the app into the background and back', () => {
    const demand = harness('active')
    demand.setAppState('background')
    demand.setAppState('active')
    expect(demand.applied).toEqual([
      { foreground: true, fromBackground: false },
      { foreground: false, fromBackground: false },
      { foreground: true, fromBackground: true }
    ])
  })

  it('stays foreground in the background while a keep-alive holds it', () => {
    const demand = harness('active')
    demand.setKeepAlive(true)
    demand.setAppState('background')
    expect(demand.applied).toEqual([{ foreground: true, fromBackground: false }])
    demand.setKeepAlive(false)
    expect(demand.applied).toEqual([
      { foreground: true, fromBackground: false },
      { foreground: false, fromBackground: false }
    ])
  })

  it('turns foreground when a keep-alive starts in the background without reporting a return', () => {
    const demand = harness('background')
    demand.setKeepAlive(true)
    expect(demand.applied).toEqual([
      { foreground: false, fromBackground: false },
      { foreground: true, fromBackground: false }
    ])
  })

  it('reports a real return even when a keep-alive already held it foreground', () => {
    const demand = harness('active')
    demand.setAppState('background')
    demand.setKeepAlive(true)
    // MobileRelayBackgroundGrace hedges this case; swallowing it would skip the probe.
    demand.setAppState('active')
    expect(demand.applied).toEqual([
      { foreground: true, fromBackground: false },
      { foreground: false, fromBackground: false },
      { foreground: true, fromBackground: false },
      { foreground: true, fromBackground: true }
    ])
    // The return is consumed once, not repeated on the next evaluation.
    demand.setKeepAlive(true)
    expect(demand.applied).toHaveLength(4)
  })

  it('never applies the same value twice in a row', () => {
    const demand = harness('active')
    demand.setAppState('active')
    demand.setKeepAlive(true)
    demand.setAppState('inactive')
    demand.setAppState('background')
    demand.setKeepAlive(true)
    expect(demand.applied).toEqual([{ foreground: true, fromBackground: false }])
  })

  it('reports a real backgrounding even while a keep-alive holds the endpoint foreground', () => {
    // MobileRelayBackgroundGrace clears its return latch only on a backgrounding; without this
    // signal a keep-alive that spans the whole trip hides it and the hedge is skipped.
    const backgrounded: number[] = []
    const keepAliveListeners = new Set<() => void>()
    const appListeners = new Set<(state: string) => void>()
    const applied: { foreground: boolean; fromBackground: boolean }[] = []
    let keepAlive = false
    startEndpointForegroundDemand({
      appState: {
        currentState: 'active',
        addEventListener: (_type, listener) => {
          appListeners.add(listener)
          return { remove: () => appListeners.delete(listener) }
        }
      },
      isKeepAliveActive: () => keepAlive,
      subscribeKeepAlive: (listener) => {
        keepAliveListeners.add(listener)
        return () => keepAliveListeners.delete(listener)
      },
      apply: (foreground, fromBackground) => applied.push({ foreground, fromBackground }),
      onAppBackgrounded: () => backgrounded.push(1)
    })
    keepAlive = true
    for (const listener of keepAliveListeners) {
      listener()
    }
    for (const listener of appListeners) {
      listener('background')
    }
    expect(backgrounded).toHaveLength(1)
    // The endpoint stays foreground: the keep-alive still holds the relay.
    expect(applied.at(-1)).toEqual({ foreground: true, fromBackground: false })
    for (const listener of appListeners) {
      listener('active')
    }
    // The return is reported, so the relay hedges instead of trusting a retained socket.
    expect(applied.at(-1)).toEqual({ foreground: true, fromBackground: true })
  })

  it('unsubscribes from both sources when stopped', () => {
    const demand = harness('active')
    demand.stop()
    expect(demand.appListeners.size).toBe(0)
    expect(demand.keepAliveListeners.size).toBe(0)
  })
})
