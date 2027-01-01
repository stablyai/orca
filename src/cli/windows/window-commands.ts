import { normalizeTypedName } from '#shared/text/typed-name-normalization'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type {
  WindowListEntry,
  WindowOwnershipListResult
} from '#shared/window-ownership/window-ownership-contracts'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { rejectNonlocalSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { printResult } from '../output/command-result-output'
import { foldTypedName } from '../projects/project-selector'
import { RuntimeClientError } from '../runtime/connection/types'

function formatWindowLine(entry: WindowListEntry, keyWidth: number): string {
  const focusMark = entry.focused ? '*' : ' '
  const liveLabel = entry.live ? '' : ' (closed)'
  return `${focusMark} ${entry.windowKey.padEnd(keyWidth)}  ${entry.kind.padEnd(9)}  ${entry.title}${liveLabel}`
}

function formatWindowList(result: WindowOwnershipListResult): string {
  if (result.windows.length === 0) {
    return 'No open windows.'
  }
  const keyWidth = Math.max(...result.windows.map((entry) => entry.windowKey.length))
  return result.windows.map((entry) => formatWindowLine(entry, keyWidth)).join('\n')
}

export function resolveWindowFocusKey(
  windows: readonly WindowListEntry[],
  selector: string
): { readonly windowKey: string; readonly title: string } {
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

  const normalized = normalizeTypedName(trimmed)
  const exactTitleMatches = windows.filter(
    (entry) => normalizeTypedName(entry.title) === normalized
  )
  const titleMatches =
    exactTitleMatches.length > 0
      ? exactTitleMatches
      : windows.filter((entry) => foldTypedName(entry.title) === foldTypedName(trimmed))
  if (titleMatches.length === 1) {
    return { windowKey: titleMatches[0].windowKey, title: titleMatches[0].title }
  }
  if (titleMatches.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous window title "${trimmed}": matched ${titleMatches.length} windows. Use the window key from \`orca window list\`.`,
      { matches: titleMatches.map((entry) => ({ windowKey: entry.windowKey, title: entry.title })) }
    )
  }

  throw new RuntimeClientError(
    'window_not_found',
    `Window not found: ${trimmed}. Run \`orca window list\` to see open windows.`
  )
}

function rejectRemoteWindowSelection(flags: ReadonlyMap<string, string | boolean>): void {
  rejectNonlocalSelectionFlags(
    flags,
    '`orca window` commands; they act only on the Orca windows of this computer. Drop the flag, or run the command on the other computer.'
  )
}

export const WINDOW_HANDLERS: Record<string, CommandHandler> = {
  'window list': async ({ flags, client, json }) => {
    rejectRemoteWindowSelection(flags)
    const response = await client.call('window.list')
    printResult(response, json, formatWindowList)
  },
  'window focus': async ({ flags, client, json }) => {
    rejectRemoteWindowSelection(flags)
    const selector = getRequiredStringFlag(flags, 'window')
    const listed = await client.call('window.list')
    const target = resolveWindowFocusKey(listed.result.windows, selector)
    const response = await client.call('window.focus', {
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
