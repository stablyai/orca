import { setImmediate } from 'node:timers/promises'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { isDeepStrictEqual } from 'node:util'
import { collectPRActionOutput } from '../../../github/pr-watch/pr-action-output'
import { JOURNAL_TOOL_OUTPUT_CAP_BYTES } from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'
import * as tools from '../../../../shared/native-chat/tools/native-chat-tool-call-script'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { qualifiedToolCallName } from '../../structured/items/codex-item-result-readers'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'

const MAX_SCRIPT = 8192
function bounded(value: unknown, forScript = false) {
  if (!Array.isArray(value)) {
    return value == null || (typeof value === 'string' && value.length <= MAX_SCRIPT)
  }
  // A non-shell launch only checks argument types and the executable, even with a large payload.
  const exe = value[0]
  if (forScript && typeof exe === 'string' && exe.length <= MAX_SCRIPT && !tools.isShell(exe)) {
    return value.length <= MAX_SCRIPT && value.every((part) => typeof part === 'string')
  }
  let remaining = MAX_SCRIPT
  for (const part of value) {
    if (typeof part !== 'string' || part.length > remaining) {
      return false
    }
    remaining -= part.length + 1
  }
  return true
}

function same(a: unknown, b: unknown) {
  return bounded(a) && bounded(b) && isDeepStrictEqual(a, b)
}

// Keep the invocation across status-only observations. A conflict needs both evidence channels.
export function actionHint(previous: unknown, item: Record<string, unknown>): unknown {
  const value = item.type === 'commandExecution' ? item : readRecord(item.arguments)
  if (value.command == null && value.cmd == null) {
    return previous
  }
  const prior = readRecord(previous)
  const old = prior.type === 'commandExecution' ? prior : readRecord(prior.arguments)
  return previous === undefined ||
    (prior.type === item.type && same(old.command, value.command) && same(old.cmd, value.cmd))
    ? item
    : null
}

function historyActionScript(
  item: CodexThreadItem,
  previous?: CodexThreadItem,
  saved?: unknown,
  latest?: unknown
) {
  const raw = readRecord(latest)
  const next = raw.type === item.type ? raw : undefined
  if (item.type === 'commandExecution') {
    const command = item.command ?? previous?.command ?? readRecord(saved).command ?? next?.command
    return typeof command === 'string' && command.length <= MAX_SCRIPT
      ? tools.nativeChatToolCallScript('shell', { command })
      : undefined
  }
  const args =
    item.arguments === undefined
      ? (previous?.arguments ?? saved ?? next?.arguments)
      : item.arguments
  const { command, cmd } = readRecord(args)
  if ((args === undefined && latest === null) || !bounded(command, true) || !bounded(cmd, true)) {
    return undefined
  }
  const name =
    item.type === 'mcpToolCall' ? qualifiedToolCallName(item, 'server', 'mcp') : 'dynamic'
  return name.length <= MAX_SCRIPT
    ? tools.nativeChatToolCallScript(name, { command, cmd })
    : undefined
}

export function collectHistoryActions(
  defer: boolean,
  minimum: number,
  ...args: Parameters<typeof historyActionScript>
) {
  const start = () =>
    collectPRActionOutput(historyActionScript(...args), JOURNAL_TOOL_OUTPUT_CAP_BYTES)
  const current = defer ? null : start()
  // A reused helper ID can name a shorter invocation in a different turn.
  const command = args[0].type === 'commandExecution'
  const reusedMcp = args[0].type === 'mcpToolCall' && minimum === 0
  return {
    current,
    minimum: command || reusedMcp ? minimum : Infinity,
    async finish(text: string, changed: boolean, check: () => void) {
      if (!defer || !changed) {
        return current?.finish()
      }
      // A replacement or extension can add another PR URL in the omitted middle.
      const actions = start()
      for (let offset = 0; actions && offset < text.length;) {
        await setImmediate()
        check()
        const part = sliceAtCodeUnitLimit(text.slice(offset), 64 * 1024)
        actions.write(part)
        offset += part.length
      }
      return actions?.finish()
    }
  }
}
