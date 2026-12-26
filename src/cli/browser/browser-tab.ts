import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import type {
  BrowserTabAnnotationsResult,
  BrowserTabCurrentResult,
  BrowserTabListResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult
} from '../../shared/browser/runtime/runtime-browser-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { formatTabAnnotations, formatTabList, formatTabShow } from './browser-format'
import { printResult } from '../output/command-result-output'
import { folderIdOfSelector } from '../../shared/workspace/identity/workspace-scope'
import { refuseFolderWorkspaceActivation } from '../workspaces/folder-workspace-mutations'
import { refuseRelayedWslWindowCommand } from '../hosts/relayed-wsl-refusal'
import {
  formatWorktreeActivate,
  type WorktreeActivateResult
} from '../workspaces/worktree-activate'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getPresentNonNegativeIntegerFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'
import { isBrowserTabSplitDirection } from '../../shared/browser/workspaces/browser-tab-split-direction'
import { getBrowserWorktreeSelector } from '../workspace-selection/workspace-selector'
import { getBrowserCommandTarget, getScopedBrowserWorktreeSelector } from './browser-command-target'

export const BROWSER_TAB_HANDLERS: Record<string, CommandHandler> = {
  'open-url': async ({ flags, client, cwd, json }) => {
    const url = getRequiredStringFlag(flags, 'url')
    let result: RuntimeRpcSuccess<{ browserPageId: string }>
    try {
      const worktree = await getScopedBrowserWorktreeSelector(flags, cwd, client)
      const fromTabId = process.env.ORCA_TAB_ID
      result = await client.call<{ browserPageId: string }>(
        'browser.openUrl',
        { url, worktree, ...(fromTabId ? { fromTabId } : {}) },
        { timeoutMs: 60_000 }
      )
    } catch (error) {
      throw withOpenUrlYourselfLine(error, url)
    }
    printResult(result, json, (v) => `Opened URL in tab ${v.browserPageId}`)
  },
  'tab list': async ({ flags, client, cwd, json }) => {
    const worktree = await getBrowserWorktreeSelector(flags, cwd, client)
    const result = await client.call<BrowserTabListResult>('browser.tabList', { worktree })
    printResult(result, json, (value) =>
      formatTabList(value, {
        showProfile: flags.has('show-profile'),
        // Without a selector the runtime lists every worktree.
        scopedToWorktree: worktree !== undefined
      })
    )
  },
  'tab show': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTabShowResult>('browser.tabShow', target)
    printResult(result, json, formatTabShow)
  },
  'tab annotations': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTabAnnotationsResult>('browser.tabAnnotations', target)
    printResult(result, json, formatTabAnnotations)
  },
  'tab current': async ({ flags, client, cwd, json }) => {
    const worktree = await getScopedBrowserWorktreeSelector(flags, cwd, client)
    const result = await client.call<BrowserTabCurrentResult>('browser.tabCurrent', { worktree })
    printResult(result, json, formatTabShow)
  },
  'tab switch': async ({ flags, client, cwd, json }) => {
    const index = getOptionalNonNegativeIntegerFlag(flags, 'index')
    const page = getOptionalStringFlag(flags, 'page')
    if (index === undefined && !page) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --index or --page')
    }
    // Page ids are globally unique; worktree is optional validation rather than an implicit filter.
    const target = await getBrowserCommandTarget(flags, cwd, client)
    // Focus surfaces the pane only in the current worktree; otherwise the renderer pre-stages it.
    const result = await client.call<BrowserTabSwitchResult>('browser.tabSwitch', {
      index,
      page,
      ...(flags.has('focus') ? { focus: true } : {}),
      ...target
    })
    printResult(result, json, (v) => `Switched to tab ${v.switched} (${v.browserPageId})`)
  },
  'tab create': async ({ flags, client, cwd, json }) => {
    const url = getOptionalStringFlag(flags, 'url')
    // An empty value, like an unset shell variable, must fail: the host would create the tab in its default profile.
    const profileId = getPresentStringFlag(flags, 'profile')
    const split = getPresentStringFlag(flags, 'split')
    if (split !== undefined && !isBrowserTabSplitDirection(split)) {
      throw new RuntimeClientError('invalid_argument', '--split must be right, left, down, or up')
    }
    const switchWorktree = flags.has('switch-worktree')
    if (switchWorktree && flags.has('headless')) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--switch-worktree shows the tab in the Orca window; --headless opens it where no window shows it. Pass one of them.'
      )
    }
    const worktree = await getScopedBrowserWorktreeSelector(flags, cwd, client)
    // Why before the create: a refused switch must not leave a tab behind in a worktree the user cannot see.
    if (switchWorktree && worktree !== undefined) {
      refuseRelayedWslWindowCommand(client, '`orca browser tab create --switch-worktree`')
    }
    const folderId = worktree === undefined ? undefined : folderIdOfSelector(worktree)
    if (switchWorktree && folderId !== undefined) {
      refuseFolderWorkspaceActivation(folderId)
    }
    // Why the caller's tab: the split should sit beside the terminal that ran the command, not
    // wherever the user last clicked. Spread conditionally so a plain create keeps its old payload.
    const callerTabId = process.env.ORCA_TAB_ID
    const result = await client.call<{ browserPageId: string }>(
      'browser.tabCreate',
      {
        url,
        worktree,
        profileId,
        ...(split ? { split, ...(callerTabId ? { splitFromTabId: callerTabId } : {}) } : {}),
        ...(flags.has('headless') ? { placement: { kind: 'server' } } : {}),
        // A CLI has no screen, so a paired caller's default 'caller' audience would show it nowhere.
        ...(flags.has('focus') || switchWorktree ? { activate: true, navigation: 'all' } : {})
      },
      { timeoutMs: 60_000 }
    )
    // Without a named worktree the tab joins the one on screen, so there is nothing to switch to.
    if (!switchWorktree || worktree === undefined) {
      printResult(result, json, (v) => `Created tab ${v.browserPageId}`)
      return
    }
    // `activate` selects the tab inside its worktree; this moves the window there, as `orca worktree activate` does.
    const activation = await client
      .call<WorktreeActivateResult>('worktree.activate', { worktree, navigation: 'host' })
      .catch((error: unknown): never => {
        // Why: the tab already exists, so running the whole command again would open a second one.
        const { browserPageId } = result.result
        // Why the remote flag: without it the copied command would ask the local Orca instead.
        const environment = client.environmentSelector
        const remote = !client.isRemote
          ? ''
          : environment
            ? ` --environment ${quoteCliCommandArgument(environment)}`
            : ' --pairing-code <the same code>'
        throw new RuntimeClientError(
          error instanceof RuntimeClientError ? error.code : 'runtime_error',
          `Created tab ${browserPageId}, but could not switch the window to it: ${error instanceof Error ? error.message : String(error)}`,
          {
            browserPageId,
            nextSteps: [
              `To switch without opening another tab, run: orca worktree activate${remote} --worktree ${quoteCliCommandArgument(worktree)}`
            ]
          }
        )
      })
    printResult(
      { ...result, result: { ...result.result, hostWindow: activation.result.hostWindow } },
      json,
      (v) =>
        `Created tab ${v.browserPageId}. ${formatWorktreeActivate(
          { worktreeId: activation.result.worktreeId, hostWindow: v.hostWindow },
          client.isRemote,
          client.environmentSelector
        )}`
    )
  },
  'tab close': async ({ flags, client, cwd, json }) => {
    const index = getPresentNonNegativeIntegerFlag(flags, 'index')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<{ closed: boolean }>('browser.tabClose', {
      index,
      ...target
    })
    const closed = result.result.closed !== false
    printResult(result, json, () =>
      closed ? 'Tab closed' : 'No tab closed: Orca found no browser tab to close.'
    )
    // A headless host reports closed: false when it found no page, so `tab close && next` stops.
    if (!closed) {
      process.exitCode = 1
    }
  },
  exec: async ({ flags, client, cwd, json }) => {
    const command = getRequiredStringFlag(flags, 'command')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    // A paired runtime reads another filesystem, so only a local caller's directory applies.
    const result = await client.call<unknown>('browser.exec', {
      command,
      ...(client.isRemote ? {} : { cwd, wslDistro: getWslCallerDistro(cwd) ?? undefined }),
      ...target
    })
    printResult(result, json, (v) => JSON.stringify(v, null, 2))
  }
}

// Why: BROWSER callers are often phone-only or headless sessions; when no desktop opens the page, the URL is their way on (#48645).
function withOpenUrlYourselfLine(error: unknown, url: string): Error {
  // The URL comes from whatever process ran BROWSER, so keep its control bytes off the terminal.
  const line = `\nOpen it in a browser yourself: ${escapeTerminalControlCharacters(url, true)}`
  if (!(error instanceof Error)) {
    return new RuntimeClientError('runtime_error', `${String(error)}${line}`)
  }
  // Amend in place: rebuilding would re-redact and copy the error's recovery data.
  error.message += line
  if (error instanceof RuntimeRpcFailureError) {
    error.response.error.message = error.message
  }
  return error
}
