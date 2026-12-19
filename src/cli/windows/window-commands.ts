import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import type {
  WindowListEntry,
  WindowOwnershipListResult
} from '../../shared/window-ownership/window-ownership-contracts'
import { getRequiredStringFlag } from '../arguments/flags'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

function formatWindowLine(entry: WindowListEntry, keyWidth: number): string {
  const focusMark = entry.focused ? '*' : ' '
  const liveLabel = entry.live ? '' : ' (closed)'
  return `${focusMark} ${entry.windowKey.padEnd(keyWidth)}  ${entry.kind.padEnd(9)}  ${entry.title}${liveLabel}`
}

export function formatWindowList(result: WindowOwnershipListResult): string {
  if (result.windows.length === 0) {
    return 'No open windows.'
  }
  const keyWidth = Math.max(...result.windows.map((entry) => entry.windowKey.length))
  return result.windows.map((entry) => formatWindowLine(entry, keyWidth)).join('\n')
}

export function resolveWindowFocusKey(
  windows: readonly WindowListEntry[],
  selector: string,
  serverFlag?: string
): { readonly windowKey: string; readonly title: string } {
  const listCommand = `orca window list${serverFlag ? ` ${serverFlag}` : ''}`
  const trimmed = selector.trim()
  if (trimmed.toLowerCase() === MAIN_WINDOW_KEY) {
    return { windowKey: MAIN_WINDOW_KEY, title: 'Main Window' }
  }

  const exactKey = windows.find((entry) => entry.windowKey === trimmed)
  if (exactKey) {
    return { windowKey: exactKey.windowKey, title: exactKey.title }
  }

  const keyPrefixMatches = windows.filter((entry) => entry.windowKey.startsWith(trimmed))
  if (keyPrefixMatches.length === 1) {
    return { windowKey: keyPrefixMatches[0].windowKey, title: keyPrefixMatches[0].title }
  }
  if (keyPrefixMatches.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous window key prefix "${trimmed}": matched ${keyPrefixMatches.length} windows.`,
      {
        matches: keyPrefixMatches.map((entry) => ({
          windowKey: entry.windowKey,
          title: entry.title
        }))
      }
    )
  }

  const lowered = trimmed.toLowerCase()
  const titleMatches = windows.filter((entry) => entry.title.toLowerCase() === lowered)
  if (titleMatches.length === 1) {
    return { windowKey: titleMatches[0].windowKey, title: titleMatches[0].title }
  }
  if (titleMatches.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous window title "${trimmed}": matched ${titleMatches.length} windows. Use the window key from \`${listCommand}\`.`,
      { matches: titleMatches.map((entry) => ({ windowKey: entry.windowKey, title: entry.title })) }
    )
  }

  throw new RuntimeClientError(
    'window_not_found',
    `Window not found: ${trimmed}. Run \`${listCommand}\` to see open windows.`
  )
}

export const WINDOW_HANDLERS: Record<string, CommandHandler> = {
  'window list': async ({ client, json }) => {
    const response = await client.call<WindowOwnershipListResult>('window.list')
    printResult(response, json, formatWindowList)
  },
  'window focus': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'window')
    const listed = await client.call<WindowOwnershipListResult>('window.list')
    const target = resolveWindowFocusKey(listed.result.windows, selector, followUpServerFlag(flags))
    const response = await client.call<{ focused: boolean }>('window.focus', {
      windowKey: target.windowKey
    })
    if (!response.result.focused) {
      throw new RuntimeClientError(
        'window_not_found',
        `Could not focus window "${target.title}" (${target.windowKey}).`
      )
    }
    printResult(
      {
        ...response,
        result: { ...response.result, windowKey: target.windowKey, title: target.title }
      },
      json,
      (result) => `Focused window: ${result.title} (${result.windowKey})`
    )
  }
}
