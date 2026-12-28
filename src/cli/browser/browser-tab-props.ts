import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  TAB_COLOR_PRESETS,
  type TabColorPresetName
} from '#shared/workspace-layout/tab-color-presets'

const HEX_COLOR = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/
const COLOR_NAMES = Object.keys(TAB_COLOR_PRESETS).join(', ')

export type BrowserTabPropsChange = {
  color?: string | null
  isPinned?: boolean
}

export function parseBrowserTabColor(raw: string): string | null {
  const value = raw.trim().toLowerCase()
  if (value === 'none') {
    return null
  }
  if (Object.hasOwn(TAB_COLOR_PRESETS, value)) {
    return TAB_COLOR_PRESETS[value as TabColorPresetName]
  }
  if (HEX_COLOR.test(value)) {
    return value
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `--color must be none, ${COLOR_NAMES}, or a #rgb/#rrggbb hex color`
  )
}

export function parseBrowserTabPinned(raw: string): boolean {
  const value = raw.trim().toLowerCase()
  if (value === 'true') {
    return true
  }
  if (value === 'false') {
    return false
  }
  throw new RuntimeClientError('invalid_argument', '--pinned must be true or false')
}

/** Applies tab props through the existing workspace-tab RPC so persistence and remote wiring stay unchanged. */
export async function applyBrowserTabProps(
  client: RuntimeClient,
  page: string,
  worktree: string | undefined,
  props: BrowserTabPropsChange
): Promise<
  RuntimeRpcSuccess<{ browserPageId: string; color?: string | null; isPinned?: boolean }>
> {
  const shown = await client.call<RpcResultByMethod['browser.tabShow']>('browser.tabShow', {
    page,
    ...(worktree && worktree !== 'all' ? { worktree } : {})
  })
  const tab = shown.result.tab
  if (!tab.unifiedTabId) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Browser page ${page} is not shown in an Orca workspace tab, so it has no color or pin state.`
    )
  }
  const selector = worktree && worktree !== 'all' ? worktree : tab.worktreeId
  if (!selector) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Browser page ${page} is not in a known workspace.`
    )
  }
  const response = await client.call<{ updated: true }>('session.tabs.setTabProps', {
    worktree: selector,
    tabId: tab.unifiedTabId,
    ...(props.color !== undefined ? { color: props.color } : {}),
    ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {})
  })
  return {
    ...response,
    result: {
      browserPageId: tab.browserPageId,
      ...(props.color !== undefined ? { color: props.color } : {}),
      ...(props.isPinned !== undefined ? { isPinned: props.isPinned } : {})
    }
  }
}
