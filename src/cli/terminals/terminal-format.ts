import { describeTerminalExitCause } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import {
  PTY_LIVE_NOTE,
  describeUnconfirmedCloseStop
} from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { describeTerminalWaitBlockedReason } from '#shared/terminal/runtime-policy/terminal-wait-blocked-reason-legacy-alias'
import {
  formatListingHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import type {
  RuntimeTerminalClose,
  RuntimeTerminalFocus,
  RuntimeTerminalListResult,
  RuntimeTerminalMetadata,
  RuntimeTerminalVisualLayout,
  RuntimeTerminalVisualLayoutNode,
  RuntimeTerminalVisualPaneNode,
  RuntimeTerminalVisualTab,
  RuntimeTerminalRead,
  RuntimeTerminalRename,
  RuntimeTerminalSetPaneTitle,
  RuntimeTerminalShow,
  RuntimeTerminalSplit,
  RuntimeTerminalWait
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'

export function formatTerminalList(
  result: WithAnnotatedHostScope<RuntimeTerminalListResult>
): string {
  const scope = formatListingHostScope(result.hostScope)
  if (result.terminals.length === 0) {
    return `No terminals listed.\n${scope}`
  }
  const body = result.terminals
    .map(
      (terminal) =>
        `${terminal.handle}  ${terminal.paneTitle ?? terminal.title ?? '(untitled)'}  ${terminal.connected ? 'connected' : 'disconnected'}${terminal.orphaned ? '  orphaned' : ''}  host=${terminal.executionHostId ?? 'unverifiable'}  ${terminal.worktreePath}\n${terminal.preview ? `preview: ${terminal.preview}` : 'preview: <empty>'}`
    )
    .join('\n\n')
  const visualLayout = formatTerminalVisualLayouts(result.visualLayouts)
  const bodyWithLayout = visualLayout ? `${body}\n\nvisual layout:\n${visualLayout}` : body
  const bodyWithScope = `${bodyWithLayout}\n\n${scope}`
  return result.truncated
    ? `${bodyWithScope}\ntruncated: showing ${result.terminals.length} of ${result.totalCount}`
    : bodyWithScope
}

function formatTerminalVisualLayouts(
  layouts: readonly RuntimeTerminalVisualLayout[] | undefined
): string | null {
  if (!layouts || layouts.length === 0) {
    return null
  }
  return layouts
    .map((layout) =>
      [
        `worktree: ${layout.worktreePath || layout.worktreeId}`,
        ...formatVisualLayoutNode(layout.root, 0)
      ].join('\n')
    )
    .join('\n\n')
}

function formatVisualLayoutNode(node: RuntimeTerminalVisualLayoutNode, depth: number): string[] {
  const indent = '  '.repeat(depth)
  if (node.type === 'split') {
    return [
      `${indent}split ${node.direction}`,
      ...formatVisualLayoutNode(node.first, depth + 1),
      ...formatVisualLayoutNode(node.second, depth + 1)
    ]
  }
  return [
    `${indent}group ${node.groupId ?? '(default)'}`,
    ...node.tabs.flatMap((tab) => formatVisualTab(tab, depth + 1))
  ]
}

function formatVisualTab(tab: RuntimeTerminalVisualTab, depth: number): string[] {
  const indent = '  '.repeat(depth)
  return [
    `${indent}tab ${tab.tabId}  ${tab.title ?? '(untitled)'}`,
    ...formatVisualPaneNode(tab.panes, depth + 1)
  ]
}

function formatVisualPaneNode(node: RuntimeTerminalVisualPaneNode, depth: number): string[] {
  const indent = '  '.repeat(depth)
  if (node.type === 'pane-split') {
    return [
      `${indent}pane split ${node.direction}`,
      ...formatVisualPaneNode(node.first, depth + 1),
      ...formatVisualPaneNode(node.second, depth + 1)
    ]
  }
  const marker = node.active ? '* ' : '  '
  return [
    `${indent}${marker}${node.handle}  ${node.paneTitle ?? node.title ?? '(untitled)'}  tab=${node.tabId} leaf=${node.leafId}`
  ]
}

export function formatTerminalMetadata({
  metadata
}: {
  metadata: RuntimeTerminalMetadata
}): string {
  return [
    `handle: ${metadata.handle}`,
    `incarnationId: ${metadata.incarnationId ?? 'none'}`,
    `connected: ${metadata.connected}`,
    ...(metadata.exitCause
      ? [`exitCause: ${describeTerminalExitCause(metadata.exitCause, 'Terminal process')}`]
      : [])
  ].join('\n')
}

export function formatTerminalShow(result: { terminal: RuntimeTerminalShow }): string {
  const terminal = result.terminal
  return [
    `handle: ${terminal.handle}`,
    `title: ${terminal.title ?? '(untitled)'}`,
    ...(terminal.paneTitle ? [`paneTitle: ${terminal.paneTitle}`] : []),
    `worktree: ${terminal.worktreePath}`,
    `branch: ${terminal.branch}`,
    `leaf: ${terminal.leafId}`,
    `ptyId: ${terminal.ptyId ?? 'none'}`,
    ...(terminal.orphaned ? ['orphaned: true'] : []),
    `connected: ${terminal.connected}`,
    `writable: ${terminal.writable}`,
    `agentWait: ${formatAgentWait(terminal.agentWait)}`,
    `preview: ${terminal.preview || '<empty>'}`
  ].join('\n')
}

function formatAgentWait(agentWait: RuntimeTerminalShow['agentWait']): string {
  if (agentWait === undefined) {
    return 'unknown (not evaluated)'
  }
  if (!agentWait) {
    return 'none'
  }
  if (!agentWait.reason) {
    return `interactive prompt (via ${agentWait.source})`
  }
  return `${describeTerminalWaitBlockedReason(agentWait.reason)} (via ${agentWait.source})`
}

/** How the caller reached this page, so the continuation repeats the same read. */
type TerminalReadInvocation = {
  terminal?: string
  limit?: number
  serverFlag?: string
}

export function formatTerminalRead(
  result: { terminal: RuntimeTerminalRead },
  invocation: TerminalReadInvocation = {}
): string {
  const terminal = result.terminal
  const oldestCursor =
    typeof terminal.oldestCursor === 'string' ? [`oldest cursor: ${terminal.oldestCursor}`] : []
  const latestCursor =
    typeof terminal.latestCursor === 'string' ? [`latest cursor: ${terminal.latestCursor}`] : []
  const limitedWarning = formatTerminalReadLimitedWarning(terminal, {
    ...invocation,
    terminal: invocation.terminal ?? terminal.handle
  })
  const header = [
    `handle: ${terminal.handle}`,
    `status: ${terminal.status}`,
    ...(terminal.source ? [`source: ${terminal.source}`] : []),
    ...(terminal.draft ? [`draft: ${JSON.stringify(terminal.draft)}`] : []),
    ...(terminal.nextCursor !== null ? [`cursor: ${terminal.nextCursor}`] : []),
    ...oldestCursor,
    ...latestCursor,
    ...(terminal.truncated ? ['warning: older output is no longer retained'] : []),
    ...(limitedWarning ? [limitedWarning] : []),
    ...(terminal.source === 'screen-unavailable'
      ? [
          'warning: no rendered screen was available, so this is accumulated output; repainted lines may appear as stacked fragments'
        ]
      : [])
  ]
  return [...header, '', ...terminal.tail].join('\n')
}

/** The read this page answered, so its cursor is paged on the same terminal and host. */
function formatTerminalReadCommand(invocation: TerminalReadInvocation, limit?: number): string {
  return [
    resolveInvokedCliCommand(),
    'terminal',
    'read',
    ...(invocation.terminal === undefined
      ? []
      : [`--terminal ${quoteCliCommandArgument(invocation.terminal)}`]),
    ...(limit === undefined ? [] : [`--limit ${limit}`]),
    ...(invocation.serverFlag === undefined ? [] : [invocation.serverFlag])
  ].join(' ')
}

function formatTerminalReadLimitedWarning(
  terminal: RuntimeTerminalRead,
  invocation: TerminalReadInvocation
): string | null {
  if (!terminal.limited) {
    return null
  }
  if (
    typeof terminal.nextCursor === 'string' &&
    typeof terminal.latestCursor === 'string' &&
    terminal.nextCursor !== terminal.latestCursor
  ) {
    const command = formatTerminalReadCommand(invocation, invocation.limit)
    return `warning: output limited; continue with ${command} --cursor ${quoteCliCommandArgument(terminal.nextCursor)}`
  }
  if (
    typeof terminal.oldestCursor === 'string' &&
    typeof terminal.latestCursor === 'string' &&
    terminal.oldestCursor !== terminal.latestCursor
  ) {
    // A tail preview's next cursor is already latest, so oldestCursor is the retained history entry point.
    const command = formatTerminalReadCommand(invocation, invocation.limit)
    const limit = invocation.limit === undefined ? ' --limit <count>' : ''
    return `warning: output limited; page retained output with ${command} --cursor ${quoteCliCommandArgument(terminal.oldestCursor)}${limit}`
  }
  return 'warning: output limited'
}

export function formatTerminalSend(result: { send: RuntimeTerminalSend }): string {
  if (!result.send.accepted) {
    const reason = result.send.refusedReason ? `: ${result.send.refusedReason}` : ''
    return `Input refused by ${result.send.handle}${reason}.`
  }
  const prompt = result.send.prompt
  if (!prompt) {
    return `Sent ${result.send.bytesWritten} ${result.send.bytesWritten === 1 ? 'byte' : 'bytes'} to ${result.send.handle}.`
  }
  return [
    `Prompt ${prompt.requestId} on ${result.send.handle}: ${prompt.stages.join(' -> ')}.`,
    `provider: ${prompt.provider}`,
    `delivery observation: ${prompt.observation}`,
    ...terminalSendWarnings(result.send).map((warning) => `warning: ${warning}`)
  ].join('\n')
}

/** The same warnings the text formatter prints, so a --json caller sees them too. */
export function terminalSendWarnings(send: RuntimeTerminalSend): string[] {
  const warning = send.accepted && send.prompt ? promptObservationWarning(send.prompt) : null
  return warning ? [warning] : []
}

function promptObservationWarning(
  prompt: NonNullable<RuntimeTerminalSend['prompt']>
): string | null {
  if (prompt.observation === 'permission') {
    return `delivery was not observed because the provider requires permission. Resolve the permission prompt in the terminal, then reissue the exact command with --retry-request ${prompt.requestId} and --wait-submit <seconds>.`
  }
  if (prompt.observation === 'incarnation_replaced') {
    return 'delivery was not observed because the terminal process was replaced. Inspect the current terminal before sending a new prompt; do not retry with this request ID.'
  }
  // Providers need swallowed-Enter recovery without turn_started, even if submit observation failed.
  if (prompt.provider !== 'unsupported' && prompt.provider !== 'old-host') {
    return prompt.stages.includes('turn_started')
      ? null
      : `input was accepted, but no turn start was observed yet (a send without --wait-submit does not wait for one). Confirm delivery by reissuing the exact command with --retry-request ${prompt.requestId} --wait-submit <seconds>; the same request ID observes this prompt instead of sending it again.`
  }
  if (prompt.observation === 'unsupported') {
    return prompt.provider === 'old-host'
      ? 'this host predates durable prompt receipts. Update Orca on the execution host, and inspect the terminal before retrying an ambiguous send.'
      : 'input was accepted, but this provider cannot report delivery. Inspect the terminal before retrying.'
  }
  return null
}

export function formatTerminalRename(result: { rename: RuntimeTerminalRename }): string {
  return result.rename.title
    ? `Renamed terminal ${result.rename.handle} to "${result.rename.title}".`
    : `Cleared title for terminal ${result.rename.handle}.`
}

export function formatTerminalSetPaneTitle(result: {
  paneTitle: RuntimeTerminalSetPaneTitle
}): string {
  return result.paneTitle.title
    ? `Set title of pane ${result.paneTitle.leafId} to "${result.paneTitle.title}".`
    : `Cleared title of pane ${result.paneTitle.leafId}.`
}

export function formatTerminalCreate(result: { terminal: RuntimeTerminalCreate }): string {
  const titleNote = result.terminal.title ? ` (title: "${result.terminal.title}")` : ''
  const surfaceNote = result.terminal.surface ? ` [${result.terminal.surface}]` : ''
  const warningNote = result.terminal.warning ? `\nwarning: ${result.terminal.warning}` : ''
  return `Created terminal ${result.terminal.handle}${titleNote}${surfaceNote}${warningNote}`
}

export function formatTerminalSplit(result: { split: RuntimeTerminalSplit }): string {
  return `Split pane ${result.split.handle} in tab ${result.split.tabId}`
}

export function formatTerminalFocus(result: { focus: RuntimeTerminalFocus }): string {
  if (result.focus.navigated === false) {
    return `Focus request for terminal ${result.focus.handle} was not confirmed.`
  }
  return `Requested focus for terminal ${result.focus.handle}.`
}

/** "PTY killed." is a claim of observed death, so only a confirmed kill earns it. */
function describePtyStop(close: RuntimeTerminalClose): string {
  if (close.ptyKilled) {
    return ' PTY killed.'
  }
  if (close.ptyStopVerdict === 'live') {
    return ` ${PTY_LIVE_NOTE}`
  }
  if (close.ptyStopVerdict === 'unverifiable') {
    return ` ${describeUnconfirmedCloseStop(close)}`
  }
  return ''
}

export function formatTerminalClose(result: { close: RuntimeTerminalClose }): string {
  if (result.close.closeMode === 'tab') {
    return `Closed terminal tab ${result.close.tabId} (${result.close.handle}).${describePtyStop(result.close)}`
  }
  return `Closed terminal ${result.close.handle}.${describePtyStop(result.close)}`
}

export function formatTerminalWait(result: { wait: RuntimeTerminalWait }): string {
  const lines = [
    `handle: ${result.wait.handle}`,
    `condition: ${result.wait.condition}`,
    `satisfied: ${result.wait.satisfied}`,
    `status: ${result.wait.status}`,
    `exitCode: ${result.wait.exitCode ?? 'null'}`
  ]
  if (result.wait.blockedReason) {
    lines.push(`blockedReason: ${describeTerminalWaitBlockedReason(result.wait.blockedReason)}`)
  }
  return lines.join('\n')
}
