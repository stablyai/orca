import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserError } from '../../../browser/browser-error'
import type { CdpCommandSender } from '../../../browser/cdp/debugger/cdp-command-sender'
import {
  AgentBrowserCreatedTab,
  parseAgentBrowserTabs
} from './external-chromium-agent-browser-protocol'
import type { ExternalChromiumBrowserSession } from './external-chromium-browser-session'
import { withExternalChromiumBrowserCdp } from './external-chromium-page-cdp'

const INTERRUPTED_ATTACH_PROBE_MS = 1000
const CLOSE_TARGET_TIMEOUT_MS = 5_000
const TargetList = lazyZodSchema(() =>
  z.object({ targetInfos: z.array(z.object({ type: z.string(), targetId: z.string() })) })
)

export class AttachedChromiumTabs {
  private readonly ownedTargetIds = new Set<string>()
  private awaitingFirstTarget = false

  constructor(private readonly driver: Pick<ExternalChromiumBrowserSession, 'run'>) {}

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

  async close(targetId: string): Promise<void> {
    if (!this.ownedTargetIds.has(targetId)) {
      throw new BrowserError('browser_tab_not_found', 'The browser tab is no longer owned by Orca.')
    }
    await this.closeTargets([targetId], CLOSE_TARGET_TIMEOUT_MS)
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
    if (this.ownedTargetIds.size) {
      await this.closeTargets([...this.ownedTargetIds], timeoutMs)
    }
  }

  private async readPinnedTarget(options: {
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<string | undefined> {
    const tabs = parseAgentBrowserTabs(await this.driver.run(['tab'], options))
    return tabs.find((tab) => tab.active)?.targetId
  }

  private closeTargets(targetIds: readonly string[], timeoutMs: number): Promise<void> {
    return withExternalChromiumBrowserCdp(
      this.driver,
      async (send) => {
        // The driver can report a close without seeing the browser's target disappear.
        const pages = await readPageTargets(send)
        const open = targetIds.filter((targetId) => pages.has(targetId))
        if (open.length && open.length === pages.size) {
          await send('Target.createTarget', { url: 'about:blank' })
        }
        await Promise.allSettled(open.map((targetId) => send('Target.closeTarget', { targetId })))
        const remaining = await readPageTargets(send)
        for (const targetId of targetIds) {
          if (!remaining.has(targetId)) {
            this.ownedTargetIds.delete(targetId)
          }
        }
        if (targetIds.some((targetId) => remaining.has(targetId))) {
          throw new BrowserError('browser_error', 'Chromium did not close an Orca tab.')
        }
      },
      timeoutMs
    )
  }
}

async function readPageTargets(send: CdpCommandSender): Promise<Set<string>> {
  const { targetInfos } = TargetList.parse(await send('Target.getTargets'))
  return new Set(
    targetInfos.filter((target) => target.type === 'page').map((target) => target.targetId)
  )
}
