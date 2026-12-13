import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserError } from '../../../browser/browser-error'
import {
  AgentBrowserCreatedTab,
  agentBrowserError,
  parseAgentBrowserTabs,
  type AgentBrowserStep
} from './external-chromium-agent-browser-protocol'
import type { ExternalChromiumBrowserSession } from './external-chromium-browser-session'

const INTERRUPTED_ATTACH_PROBE_MS = 1000

export class AttachedChromiumTabs {
  private readonly ownedTargetIds = new Set<string>()
  private awaitingFirstTarget = false

  constructor(private readonly driver: Pick<ExternalChromiumBrowserSession, 'run' | 'runSteps'>) {}

  async start(signal?: AbortSignal): Promise<string> {
    this.awaitingFirstTarget = true
    const target = await this.readPinnedTarget({ signal })
    if (!target) {
      throw new BrowserError(BROWSER_UNAVAILABLE_ERROR_CODE, 'Chromium did not open an Orca tab.')
    }
    this.ownedTargetIds.add(target)
    this.awaitingFirstTarget = false
    return target
  }

  async create(url: string): Promise<string> {
    const { targetId } = AgentBrowserCreatedTab.parse(await this.driver.run(['tab', 'new', url]))
    if (!targetId) {
      throw new BrowserError('browser_error', 'The Chromium driver did not return a target ID.')
    }
    this.ownedTargetIds.add(targetId)
    return targetId
  }

  async close(targetId: string, timeoutMs?: number): Promise<void> {
    if (!this.ownedTargetIds.has(targetId)) {
      throw new BrowserError('browser_tab_not_found', 'The browser tab is no longer owned by Orca.')
    }
    const [step] = await this.driver.runSteps([['tab', 'close', targetId]], { timeoutMs })
    await this.finishClose(targetId, step, timeoutMs)
  }

  async closeAll(timeoutMs: number): Promise<void> {
    if (this.awaitingFirstTarget) {
      // The command client can abort before receiving an answer from the pinned daemon. Its
      // fresh session never adopts an owner tab, so a brief probe can recover its initial target.
      const target = await this.readPinnedTarget({ timeoutMs: INTERRUPTED_ATTACH_PROBE_MS }).catch(
        () => undefined
      )
      if (target) {
        this.ownedTargetIds.add(target)
      }
      this.awaitingFirstTarget = false
    }
    const targets = [...this.ownedTargetIds]
    if (!targets.length) {
      return
    }
    const steps = await this.driver.runSteps(
      targets.map((targetId) => ['tab', 'close', targetId]),
      { timeoutMs }
    )
    for (const [index, targetId] of targets.entries()) {
      await this.finishClose(targetId, steps[index], timeoutMs).catch(() => undefined)
    }
  }

  private async readPinnedTarget(options: {
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<string | undefined> {
    const tabs = parseAgentBrowserTabs(await this.driver.run(['tab'], options))
    return tabs.find((tab) => tab.active)?.targetId
  }

  private async finishClose(
    targetId: string,
    step: AgentBrowserStep | undefined,
    timeoutMs?: number
  ): Promise<void> {
    if (!step?.success && /cannot close the last tab/i.test(step?.error ?? '')) {
      // Chrome can exit when its last tab closes. Leave a blank tab in the owner browser.
      const [, close] = await this.driver.runSteps(
        [
          ['tab', 'new', 'about:blank'],
          ['tab', 'close', targetId]
        ],
        { bail: true, timeoutMs }
      )
      step = close
    }
    if (!step?.success) {
      throw agentBrowserError(step?.error)
    }
    this.ownedTargetIds.delete(targetId)
  }
}
