// A setup's browser page must be one of its own agent's tabs: a stale or copied page id would let one
// agent's key download finish another agent's setup.
import type { z } from 'zod'
import type { GoogleSetupWrite } from '../../shared/rpc-contract/google-setup-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getRuntimeBrowserPageRegistry } from '../runtime/browser/client-pages/runtime-browser-page-registry'
import { hasRuntimeBrowserEngineSessionTab } from '../runtime/browser/installation/runtime-browser-commands-factory'
import type { Bot } from '../../shared/bot-types'
import { InvalidArgumentError } from '../runtime/rpc/core'

/** This host's own browser, when it has one: which workspace a tab of it belongs to. */
let ownBrowserPageWorkspace: ((browserPageId: string) => string | null) | null = null

export function setOwnBrowserPageWorkspace(
  next: ((browserPageId: string) => string | null) | null
): void {
  ownBrowserPageWorkspace = next
}

export function requireSetupPageInAgentWorkspace(
  runtime: { bots: { list(): readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[] } },
  botId: string,
  change: z.infer<typeof GoogleSetupWrite>['change']
): void {
  const page = 'browserPageId' in change ? change.browserPageId : undefined
  if (!page) {
    return
  }
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  const botWorkspace = bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  const workspace =
    getRuntimeBrowserPageRegistry(runtime).getPage(page)?.workspaceId ??
    ownBrowserPageWorkspace?.(page) ??
    null
  if (botWorkspace && workspace === botWorkspace) {
    return
  }
  // Check only this bot's own workspace so engine tabs in other workspaces never leak existence.
  if (botWorkspace && hasRuntimeBrowserEngineSessionTab(botWorkspace, page)) {
    throw new InvalidArgumentError(
      `Browser page ${page} is running in this server's headless browser rather than a paired Orca desktop browser, so Orca cannot capture the Google app key download on it. Open the setup tab on a connected paired Orca desktop from your folder with \`orca open-url --url https://console.cloud.google.com/ --json\` and pass its \`browserPageId\`, or use the \`guide-browser\` setup path if no paired desktop is available.`
    )
  }
  throw new InvalidArgumentError(
    `Browser page ${page} isn't one of this agent's tabs. Open the setup's tab from your own folder with \`tab create\` and use its id.`
  )
}
