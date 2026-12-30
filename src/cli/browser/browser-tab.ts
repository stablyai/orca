import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import {
  DESKTOP_BROWSER_BRIDGE_MAX_PENDING,
  DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
  DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY
} from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { randomUUID } from 'node:crypto'
import { normalizeBrowserPageReference } from '../tab-reference/copied-tab-reference'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { getWslCallerDistro } from '../hosts/wsl-caller-distro'
import type { CommandHandler } from '../dispatch/dispatch'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { formatTabAnnotations, formatTabList, formatTabShow } from './browser-format'
import { printBrowserResult } from './browser-result-output'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getPresentNonNegativeIntegerFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'
import { isBrowserTabSplitDirection } from '../../shared/browser/workspaces/browser-tab-split-direction'
import {
  getBrowserWorktreeSelector,
  unlistedCallerWslFolder
} from '../workspace-selection/workspace-selector'
import { getBrowserCommandTarget, getScopedBrowserWorktreeSelector } from './browser-command-target'

export const BROWSER_TAB_HANDLERS: Record<string, CommandHandler> = {
  'open-url': async ({ flags, client, cwd, json }) => {
    const url = getRequiredStringFlag(flags, 'url')
    let result: RuntimeRpcSuccess<RpcResultByMethod['browser.openUrl']>
    try {
      const worktree = await getScopedBrowserWorktreeSelector(flags, cwd, client, {
        withoutPage: true
      })
      const fromTabId = process.env.ORCA_TAB_ID
      result = await client.call<RpcResultByMethod['browser.openUrl']>(
        'browser.openUrl',
        { url, worktree, ...(fromTabId ? { fromTabId } : {}) },
        { timeoutMs: 60_000 }
      )
    } catch (error) {
      throw withOpenUrlYourselfLine(error, url)
    }
    printBrowserResult(result, json, (v) => `Opened URL in tab ${v.browserPageId}`)
  },
  'tab list': async ({ flags, client, cwd, json }) => {
    // Unset lists every workspace's tabs.
    const worktree = await getBrowserWorktreeSelector(flags, cwd, client, {
      unmatchedWslFolder: 'unset'
    })
    const result = await client.call('browser.tabList', { worktree })
    printBrowserResult(result, json, (value) =>
      formatTabList(value, {
        showProfile: flags.has('show-profile'),
        // Without a selector the runtime lists every worktree.
        scopedToWorktree: worktree !== undefined
      })
    )
  },
  'tab show': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<RpcResultByMethod['browser.tabShow']>(
      'browser.tabShow',
      target
    )
    printBrowserResult(result, json, formatTabShow)
  },
  'tab annotations': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.tabAnnotations', target)
    printBrowserResult(result, json, formatTabAnnotations)
  },
  'tab current': async ({ flags, client, cwd, json }) => {
    const worktree = await getScopedBrowserWorktreeSelector(flags, cwd, client, {
      withoutPage: true
    })
    const result = await client.call('browser.tabCurrent', { worktree })
    printBrowserResult(result, json, formatTabShow)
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
    const result = await client.call('browser.tabSwitch', {
      index,
      page,
      ...(flags.has('focus') ? { focus: true } : {}),
      ...target
    })
    printBrowserResult(result, json, (v) => `Switched to tab ${v.switched} (${v.browserPageId})`)
  },
  'tab create': async ({ flags, client, cwd, json }) => {
    const url = getOptionalStringFlag(flags, 'url')
    // An empty value, like an unset shell variable, must fail: the host would create the tab in its default profile.
    const profileId = getPresentStringFlag(flags, 'profile')
    const split = getPresentStringFlag(flags, 'split')
    if (split !== undefined && !isBrowserTabSplitDirection(split)) {
      throw new RuntimeClientError('invalid_argument', '--split must be right, left, down, or up')
    }
    const onThisDevice = flags.has('on-this-device')
    if (onThisDevice && (flags.has('headless') || client.isRemote)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--on-this-device opens the tab in the Orca desktop on this computer; leave out --headless, --environment and --pairing-code.'
      )
    }
    // Not by cwd: a Windows shell in a \\wsl.localhost folder is on this computer.
    if (onThisDevice && getWslCallerDistro('')) {
      throw new RuntimeClientError(
        'invalid_argument',
        "--on-this-device uses Windows' network, not this WSL distro's. Run the command from a Windows shell."
      )
    }
    const worktree = await getScopedBrowserWorktreeSelector(flags, cwd, client, {
      unmatchedWslFolder: onThisDevice ? 'unset' : 'refuse',
      withoutPage: true
    })
    // A moved project's workspace is on its WSL host, which only the window lists. As for any folder,
    // the workspace around it goes before the caller's own, which `worktree` then names.
    const wslFolder =
      onThisDevice && [undefined, 'all'].includes(getPresentStringFlag(flags, 'worktree'))
        ? await unlistedCallerWslFolder(cwd, client)
        : undefined
    if (
      onThisDevice &&
      worktree === undefined &&
      !wslFolder &&
      !isFloatingWorkspaceId(process.env.ORCA_WORKTREE_ID)
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Orca can't tell which workspace the tab belongs in: ${cwd} is in none, and this is not an Orca terminal. Pass --worktree <selector>.`
      )
    }
    // Why the caller's tab: the split should sit beside the terminal that ran the command, not
    // wherever the user last clicked. Spread conditionally so a plain create keeps its old payload.
    const callerTabId = process.env.ORCA_TAB_ID
    const result = await client.call(
      'browser.tabCreate',
      {
        url,
        worktree,
        profileId,
        ...(split ? { split, ...(callerTabId ? { splitFromTabId: callerTabId } : {}) } : {}),
        ...(flags.has('headless') ? { placement: { kind: 'server' } } : {}),
        ...(onThisDevice ? { placement: { kind: 'thisDevice', wslFolder } } : {}),
        // A CLI has no screen, so a paired caller's default 'caller' audience would show it nowhere.
        ...(flags.has('focus') ? { activate: true, navigation: 'all' } : {})
      },
      { timeoutMs: 60_000 }
    )
    printBrowserResult(result, json, (v) => `Created tab ${v.browserPageId}`)
  },
  'tab close': async ({ flags, client, cwd, json }) => {
    const pages = getPresentStringFlag(flags, 'pages')
    if (pages !== undefined) {
      const ids = pages.split(',').map((id) => normalizeBrowserPageReference(id.trim()))
      if (
        flags.has('index') ||
        flags.has('page') ||
        ids.length < 2 ||
        ids.length > 200 ||
        ids.some((id) => !id.trim()) ||
        new Set(ids).size !== ids.length
      ) {
        throw new RuntimeClientError(
          'invalid_argument',
          'Use --pages with 2 to 200 distinct page IDs, without --page or --index.'
        )
      }
      const { worktree } = await getBrowserCommandTarget(
        new Map(flags).set('page', ids[0]),
        cwd,
        client
      )
      const closeBatchId = randomUUID()
      const bridge =
        !client.isRemote &&
        (await client.call('status.get')).result.capabilities?.includes(
          DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY
        )
      let results: RpcResultByMethod['browser.tabCloseBatch']['results'] = null
      let limit = ids.length
      if (bridge) {
        try {
          const batch = await client.call(
            'browser.tabCloseBatch',
            { pages: ids, worktree, closeBatchId },
            { timeoutMs: 65_000 }
          )
          results = batch.result.results
        } catch (error) {
          // Only these refusals precede dispatch. A lost reply may mean pages already closed.
          if (
            !(error instanceof RuntimeRpcFailureError) ||
            (!isMethodMissing(error, HOSTS_BEFORE.v1_4_328) &&
              error.code !== DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE)
          ) {
            throw error
          }
          limit = DESKTOP_BROWSER_BRIDGE_MAX_PENDING
        }
      }
      if (results === null) {
        const replies = await mapSettledWithConcurrency(ids, limit, (page) =>
          client.call('browser.tabClose', { page, worktree, closeBatchId })
        )
        results = replies.map((reply, index) => ({
          page: ids[index],
          closed: reply.status === 'fulfilled' && reply.value.result.closed !== false,
          ...(reply.status === 'rejected'
            ? { error: reply.reason instanceof Error ? reply.reason.message : 'Close failed' }
            : {})
        }))
      }
      const closed = results.filter((result) => result.closed).length
      console.log(json ? JSON.stringify({ results }) : `Closed ${closed} of ${ids.length} pages`)
      if (closed !== ids.length) {
        process.exitCode = 1
      }
      return
    }
    const index = getPresentNonNegativeIntegerFlag(flags, 'index')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call('browser.tabClose', {
      index,
      ...target
    })
    const closed = result.result.closed !== false
    printBrowserResult(result, json, () =>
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
    printBrowserResult(result, json, (v) => JSON.stringify(v, null, 2))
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
