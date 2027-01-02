import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type {
  ComputerListWindowsResult,
  ComputerSnapshotData,
  ComputerSnapshotResult,
  ComputerWindowListWindow
} from '#shared/computer/computer-use-runtime-types'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { parseComputerTreeText } from '#shared/computer/computer-use-tree-text'
import {
  computerTreeElementsMatching,
  isComputerTreeElementDisabled,
  queryComputerTreeText
} from './computer-tree-query'
import { cliErrorCode } from '../output/cli-error'
import { formatGetAppState, formatListWindows } from './computer-format'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { errorMessage } from '#shared/errors/error-message'

export type ComputerWaitCondition =
  | { kind: 'text'; value: string }
  | { kind: 'enabled'; value: string }
  | { kind: 'window-title'; value: string }

type ComputerTreeWaitCondition = Exclude<ComputerWaitCondition, { kind: 'window-title' }>

type ComputerWaitSummary = ComputerWaitCondition & { elapsedMs: number }

type ComputerWaitSnapshotResult = ComputerSnapshotResult & { wait: ComputerWaitSummary }

type ComputerWaitWindowsResult = ComputerListWindowsResult & { wait: ComputerWaitSummary }

const POLL_INTERVAL_MS = 250
// Why: a read started near the deadline still gets long enough to answer for a large window.
const MIN_READ_TIMEOUT_MS = 2_000
// Why: the app or window may not exist yet; waiting for it to appear is part of the wait.
const NOT_YET_CODES = new Set(['app_not_found', 'window_not_found', 'window_stale'])

type Poll<T> = {
  call: (timeoutMs: number) => Promise<RuntimeRpcSuccess<T>>
  check: (result: T) => string | null
}

// Polls the same reads every provider and runtime version serves, so the wait needs no host support.
export async function waitForComputerSnapshot(
  client: RuntimeClient,
  condition: ComputerTreeWaitCondition,
  params: Record<string, unknown>,
  timeoutMs: number,
  serverFlag?: string
): Promise<RuntimeRpcSuccess<ComputerWaitSnapshotResult>> {
  const startedAt = Date.now()
  if (condition.kind === 'enabled') {
    await assertDisabledStateSupported(client, Math.max(timeoutMs, MIN_READ_TIMEOUT_MS))
  }
  const { response, elapsedMs } = await pollUntil(
    condition,
    startedAt,
    timeoutMs,
    {
      call: (readTimeoutMs) =>
        client.call<RpcResultByMethod['computer.getAppState']>(
          'computer.getAppState',
          { ...params, noScreenshot: true },
          { timeoutMs: readTimeoutMs }
        ),
      check: (result) => snapshotMiss(condition, result.snapshot)
    },
    serverFlag
  )
  const { snapshot } = response.result
  return {
    ...response,
    result: {
      ...response.result,
      snapshot: {
        ...snapshot,
        treeText: queryComputerTreeText(snapshot.treeText, { query: condition.value })
      },
      wait: { ...condition, elapsedMs }
    }
  }
}

export async function waitForComputerWindowTitle(
  client: RuntimeClient,
  condition: Extract<ComputerWaitCondition, { kind: 'window-title' }>,
  app: string,
  timeoutMs: number,
  serverFlag?: string
): Promise<RuntimeRpcSuccess<ComputerWaitWindowsResult>> {
  const { response, elapsedMs } = await pollUntil(
    condition,
    Date.now(),
    timeoutMs,
    {
      call: (readTimeoutMs) =>
        client.call('computer.listWindows', { app }, { timeoutMs: readTimeoutMs }),
      check: (result) => windowTitleMiss(result.windows, condition.value)
    },
    serverFlag
  )
  return {
    ...response,
    result: {
      ...response.result,
      windows: matchingWindows(response.result.windows, condition.value),
      wait: { ...condition, elapsedMs }
    }
  }
}

function snapshotMiss(
  condition: ComputerTreeWaitCondition,
  snapshot: ComputerSnapshotData
): string | null {
  const matches = computerTreeElementsMatching(
    parseComputerTreeText(snapshot.treeText).elements,
    condition.value
  )
  if (matches.length === 0) {
    return `no element contains "${condition.value}"`
  }
  if (condition.kind === 'text') {
    return null
  }
  const disabledIndexes =
    snapshot.disabledElementIndexes && new Set(snapshot.disabledElementIndexes)
  const disabled = matches.filter((element) =>
    isComputerTreeElementDisabled(element, disabledIndexes)
  )
  if (disabled.length === 0) {
    return null
  }
  return `${disabled.length} of ${matches.length} matching elements are disabled: ${disabled
    .slice(0, 3)
    .map((element) => element.lines[0].trim())
    .join(' | ')}`
}

function windowTitleMiss(windows: ComputerWindowListWindow[], title: string): string | null {
  if (matchingWindows(windows, title).length > 0) {
    return null
  }
  if (windows.length > 0 && windows.every((window) => window.title === '')) {
    return 'every window title is empty (on macOS, window titles need the Screen Recording permission)'
  }
  return `its windows are ${windows.map((window) => `"${window.title}"`).join(', ') || 'none'}`
}

function matchingWindows(
  windows: ComputerWindowListWindow[],
  title: string
): ComputerWindowListWindow[] {
  const searchWords = toSearchWords(title)
  if (searchWords.length === 0) {
    return windows
  }
  return windows.filter((window) => {
    const folded = foldSearchText(window.title)
    return searchWords.every((word) => includesComposedSearchText(folded, word))
  })
}

async function assertDisabledStateSupported(
  client: RuntimeClient,
  readTimeoutMs: number
): Promise<void> {
  const { result } = await client.call('computer.capabilities', {}, { timeoutMs: readTimeoutMs })
  if (result.supports.observation.disabledState !== true) {
    // Why: without the trait every element reads as enabled, so the wait would pass at once.
    throw new RuntimeClientError(
      'unsupported_capability',
      `The ${result.provider} computer-use provider on this host does not report disabled elements, so --enabled cannot be checked. Update Orca on that host, or wait with --text instead.`
    )
  }
}

async function pollUntil<T>(
  condition: ComputerWaitCondition,
  startedAt: number,
  timeoutMs: number,
  poll: Poll<T>,
  serverFlag?: string
): Promise<{ response: RuntimeRpcSuccess<T>; elapsedMs: number }> {
  for (;;) {
    let miss: string
    try {
      const remainingMs = timeoutMs - (Date.now() - startedAt)
      const response = await poll.call(Math.max(remainingMs, MIN_READ_TIMEOUT_MS))
      const result = poll.check(response.result)
      if (result === null) {
        return { response, elapsedMs: Date.now() - startedAt }
      }
      miss = result
    } catch (error) {
      const code = cliErrorCode(error)
      if (code === 'runtime_timeout' && Date.now() - startedAt >= timeoutMs) {
        miss = 'the last read did not answer before the deadline'
      } else if (code && NOT_YET_CODES.has(code)) {
        miss = `${code}: ${errorMessage(error)}`
      } else {
        throw error
      }
    }
    const remainingMs = timeoutMs - (Date.now() - startedAt)
    if (remainingMs <= 0) {
      throw waitTimeoutError(condition, timeoutMs, miss, serverFlag)
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_INTERVAL_MS, remainingMs)))
  }
}

function waitTimeoutError(
  condition: ComputerWaitCondition,
  timeoutMs: number,
  lastSeen: string,
  serverFlag?: string
): RuntimeClientError {
  const goal =
    condition.kind === 'text'
      ? `an element containing "${condition.value}"`
      : condition.kind === 'enabled'
        ? `elements containing "${condition.value}" to be enabled`
        : `a window titled "${condition.value}"`
  return new RuntimeClientError(
    'wait_timeout',
    `Timed out after ${timeoutMs} ms waiting for ${goal}; last check: ${lastSeen}.`,
    {
      nextSteps: [
        `Run \`orca computer get-app-state --app <app> --json${serverFlag ? ` ${serverFlag}` : ''}\` to see what the app shows now.`,
        'If the app is still working, wait again with a longer --timeout; otherwise match text the tree actually shows.',
        ...(condition.kind === 'enabled'
          ? ['Every matching element must be enabled, so use text only the intended control shows.']
          : [])
      ]
    }
  )
}

export function formatComputerWaitSnapshot(result: ComputerWaitSnapshotResult): string {
  return `${waitHeadline(result.wait)}\n${formatGetAppState(result)}`
}

export function formatComputerWaitWindows(result: ComputerWaitWindowsResult): string {
  return `${waitHeadline(result.wait)}\n${formatListWindows(result)}`
}

function waitHeadline(wait: ComputerWaitSummary): string {
  return `Condition --${wait.kind} "${wait.value}" held after ${wait.elapsedMs} ms.`
}
