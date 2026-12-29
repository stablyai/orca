// A setup's browser page must be one of its own agent's tabs: a stale or copied page id would let one
// agent's key download finish another agent's setup.
import { z } from 'zod'
import { sameBotHome, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { Bot } from '#shared/bot-types'
import { DESKTOP_BROWSER_BRIDGE_SCOPE_CODE } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { GoogleSetupWrite } from '#shared/rpc-contract/google-setup-params'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey
} from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BrowserError } from '../browser/browser-error'
import { getRuntimeBrowserPageRegistry } from '../runtime/browser/client-pages/runtime-browser-page-registry'
import type { RuntimeKey } from '../runtime/construction/runtime-key'
import { getActiveRpcDesktopBridgeRequester } from '../runtime/rpc/callers/active-call'
import {
  isDesktopBrowserBridgeHostEnabled,
  peekDesktopBrowserBridgeRegistry
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-registry'
import { InvalidArgumentError } from '../runtime/rpc/core'

// Leaves the desktop 10s after DESKTOP_DEADLINE_MARGIN_MS, above the 5s renderer scope reply budget.
const DESKTOP_BRIDGE_PAGE_CHECK_TIMEOUT_MS = 20_000
const DesktopBridgeTabListResult = lazyZodSchema(() =>
  z.object({
    tabs: z.array(
      z.object({ browserPageId: z.string(), worktreeId: z.string().nullable().optional() })
    )
  })
)

/** This host's own browser, when it has one: which workspace a tab of it belongs to. */
let ownBrowserPageWorkspace: ((browserPageId: string) => string | null) | null = null
export function setOwnBrowserPageWorkspace(
  next: ((browserPageId: string) => string | null) | null
): void {
  ownBrowserPageWorkspace = next
}

const pageNotOwnedError = (page: string): InvalidArgumentError =>
  new InvalidArgumentError(
    `Browser page ${page} isn't one of this agent's tabs. Open the setup's tab from your own folder with \`tab create\` and use its id.`
  )

const isTeammateSetup = (home: BotHomeOf | null | undefined): boolean =>
  Boolean(home && home !== 'owner')

function matchesClientPageWorkspace(
  workspaceId: string,
  botId: string,
  expectedWorkspace: string,
  setupHome: BotHomeOf | null | undefined
): boolean {
  if (!isPersonWorkspaceKey(workspaceId)) {
    return !isTeammateSetup(setupHome) && workspaceId === expectedWorkspace
  }
  const parsed = parsePersonWorkspaceKey(workspaceId)
  return Boolean(
    parsed &&
    parsed.botId === botId &&
    folderWorkspaceKey(parsed.folderWorkspaceId) === expectedWorkspace &&
    setupHome &&
    sameBotHome({ accountId: parsed.accountId }, setupHome)
  )
}

async function isDesktopBridgeTabInWorkspace(
  runtime: RuntimeKey,
  page: string,
  expectedWorkspace: string,
  signal?: AbortSignal
): Promise<boolean> {
  const bridge = peekDesktopBrowserBridgeRegistry(runtime)
  if (!bridge?.hasAttachment()) {
    return false
  }
  let result: unknown
  try {
    const active = getActiveRpcDesktopBridgeRequester()
    const { attachmentId } = bridge.selectAttachment({
      page,
      ...(active?.peerKey ? { peerKey: active.peerKey } : {}),
      ...(active?.agentSessionId ? { agentSessionId: active.agentSessionId } : {}),
      ...(active?.terminalHandle ? { terminalHandle: active.terminalHandle } : {})
    })
    result = await bridge.forward(
      {
        method: 'browser.tabList',
        params: { worktree: `id:${expectedWorkspace}` },
        workspaceId: expectedWorkspace,
        attachmentId
      },
      { timeoutMs: DESKTOP_BRIDGE_PAGE_CHECK_TIMEOUT_MS, signal }
    )
  } catch (error) {
    if (error instanceof BrowserError) {
      if (error.code === DESKTOP_BROWSER_BRIDGE_SCOPE_CODE) {
        return false
      }
      if (error.code === 'browser_aborted') {
        throw error
      }
      throw new InvalidArgumentError(
        `Could not verify browser page ${page} on the paired desktop: ${error.message}`
      )
    }
    throw error
  }
  const parsed = DesktopBridgeTabListResult.safeParse(result)
  if (!parsed.success) {
    throw new InvalidArgumentError(
      `Could not verify browser page ${page}: the paired desktop returned an unreadable tab list.`
    )
  }
  return parsed.data.tabs.some(
    (tab) => tab.browserPageId === page && tab.worktreeId === expectedWorkspace
  )
}

export async function requireSetupPageInAgentWorkspace(
  runtime: RuntimeKey & {
    parts: { bots: { records: { list(): readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[] } } }
  },
  botId: string,
  change: z.infer<typeof GoogleSetupWrite>['change'],
  options?: { signal?: AbortSignal; setupHome?: BotHomeOf | null }
): Promise<void> {
  const page = 'browserPageId' in change ? change.browserPageId : undefined
  if (!page) {
    return
  }
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw pageNotOwnedError(page)
  }
  const expectedWorkspace = folderWorkspaceKey(bot.folderWorkspaceId)
  const clientPage = getRuntimeBrowserPageRegistry(runtime).getPage(page)
  if (clientPage) {
    if (
      !matchesClientPageWorkspace(
        clientPage.workspaceId,
        botId,
        expectedWorkspace,
        options?.setupHome
      )
    ) {
      throw pageNotOwnedError(page)
    }
    return
  }
  const ownWorkspace = ownBrowserPageWorkspace?.(page) ?? null
  if (ownWorkspace !== null) {
    if (isTeammateSetup(options?.setupHome) || ownWorkspace !== expectedWorkspace) {
      throw pageNotOwnedError(page)
    }
    return
  }
  if (
    !isTeammateSetup(options?.setupHome) &&
    isDesktopBrowserBridgeHostEnabled() &&
    (await isDesktopBridgeTabInWorkspace(runtime, page, expectedWorkspace, options?.signal))
  ) {
    return
  }
  throw pageNotOwnedError(page)
}
