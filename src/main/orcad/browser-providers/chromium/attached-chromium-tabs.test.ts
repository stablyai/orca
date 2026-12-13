import { describe, expect, it, vi } from 'vitest'
import { AttachedChromiumTabs } from './attached-chromium-tabs'
import {
  normalizeAttachedChromiumTabKeys,
  parseAgentBrowserTabs
} from './external-chromium-agent-browser-protocol'

const target = '6421AA6088F3B7019EED5291F6A02137'
const ownerTarget = 'E03C2415711BC8ADF02C4B3791F8A1DB'
const ownerPage = {
  tabId: 't1',
  targetId: ownerTarget,
  active: false,
  title: '',
  url: 'about:blank'
}
const orcaPage = { ...ownerPage, targetId: target, tabId: 't2', active: true }

describe('AttachedChromiumTabs', () => {
  it('uses the same tab key after the driver renumbers an attached target', async () => {
    const first = normalizeAttachedChromiumTabKeys(['tab'], { tabs: [orcaPage] })
    const after = normalizeAttachedChromiumTabKeys(['tab'], {
      tabs: [
        { ...ownerPage, tabId: 't2' },
        { ...orcaPage, tabId: 't1' }
      ]
    })
    expect(parseAgentBrowserTabs(first)[0].tabId).toBe(target)
    expect(parseAgentBrowserTabs(after).map((tab) => tab.tabId)).toEqual([ownerTarget, target])

    const driver = { run: vi.fn().mockResolvedValue(first), runSteps: vi.fn() }
    driver.runSteps.mockResolvedValue([{ success: true }])
    const tabs = new AttachedChromiumTabs(driver)
    expect(await tabs.start()).toBe(target)
    await tabs.closeAll(100)
    expect(driver.runSteps).toHaveBeenCalledExactlyOnceWith([['tab', 'close', target]], {
      timeoutMs: 100
    })
  })

  it('passes the start signal and recovers only the pinned target after interruption', async () => {
    const controller = new AbortController()
    const driver = { run: vi.fn(), runSteps: vi.fn().mockResolvedValue([{ success: true }]) }
    driver.run.mockRejectedValueOnce(new Error('aborted')).mockResolvedValue({
      tabs: [ownerPage, orcaPage]
    })
    const tabs = new AttachedChromiumTabs(driver)
    await expect(tabs.start(controller.signal)).rejects.toThrow('aborted')
    expect(driver.run).toHaveBeenNthCalledWith(1, ['tab'], { signal: controller.signal })
    await tabs.closeAll(100)
    expect(driver.run).toHaveBeenNthCalledWith(2, ['tab'], { timeoutMs: 1000 })
    expect(driver.runSteps).toHaveBeenCalledExactlyOnceWith([['tab', 'close', target]], {
      timeoutMs: 100
    })
  })

  it('leaves a blank tab when removing the last owned target, then drops that ownership', async () => {
    const driver = {
      run: vi.fn().mockResolvedValue({ tabs: [orcaPage] }),
      runSteps: vi.fn()
    }
    driver.runSteps
      .mockResolvedValueOnce([{ success: false, error: 'Cannot close the last tab' }])
      .mockResolvedValueOnce([{ success: true }, { success: true }])
    const tabs = new AttachedChromiumTabs(driver)
    await tabs.start()
    await tabs.closeAll(100)
    expect(driver.runSteps).toHaveBeenNthCalledWith(
      2,
      [
        ['tab', 'new', 'about:blank'],
        ['tab', 'close', target]
      ],
      { bail: true, timeoutMs: 100 }
    )
    await tabs.closeAll(100)
    expect(driver.runSteps).toHaveBeenCalledTimes(2)
  })

  it('retains ownership after a failed close so another cleanup can retry', async () => {
    const driver = { run: vi.fn().mockResolvedValue({ tabs: [orcaPage] }), runSteps: vi.fn() }
    driver.runSteps
      .mockResolvedValueOnce([{ success: false, error: 'browser connection lost' }])
      .mockResolvedValueOnce([{ success: true }])
    const tabs = new AttachedChromiumTabs(driver)
    await tabs.start()
    await tabs.closeAll(100)
    await tabs.closeAll(100)
    expect(driver.runSteps.mock.calls.map(([commands]) => commands)).toEqual([
      [['tab', 'close', target]],
      [['tab', 'close', target]]
    ])
  })
})
