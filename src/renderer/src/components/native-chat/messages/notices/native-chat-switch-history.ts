import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  NativeChatMessage,
  NativeChatToolCallBlock
} from '#shared/native-chat/native-chat-types'
import { nativeChatNoticeLook } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { displayedEffortLevel } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { harnessSwitchModelLabel } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import { nativeChatToolCallScript } from '#shared/native-chat/tools/native-chat-tool-call-script'
import { posixShellWords } from '#shared/native-chat/tools/native-chat-tool-preview-prefix'
import { normalizeToolInput } from '#shared/native-chat/tools/native-chat-tool-summary'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'

const effortRanks = new Map([
  ['none', 0],
  ['off', 0],
  ['minimal', 0],
  ['low', 1],
  ['medium', 2],
  ['high', 3],
  ['xhigh', 4],
  ['max', 4],
  ['ultra', 4]
])
type Endpoint = { id: string; label: string; series?: string; tier?: number; effort?: string }
export const effortLevel = (e: Endpoint) => (e.effort ? effortRanks.get(e.effort) : undefined)
export function effortDirection({ from, to }: ModelSwitch) {
  const a = effortLevel(from),
    b = effortLevel(to)
  return a === undefined || b === undefined ? 0 : Math.sign(b - a)
}
type Check = { name: string; result: 'unknown' | 'failed' | 'passed' | 'running' }
export type ModelSwitch = {
  id: string
  at: number | null
  automatic: boolean
  gap?: boolean
  from: Endpoint
  to: Endpoint
  checks: (Check & { id: string })[]
}

// Only compare named tiers within one release line. A model switch says nothing about effort.
function endpoint(agent: string, model: string, label?: string): Endpoint {
  const base = { id: `${agent}/${model}`, label: harnessSwitchModelLabel(agent, model, label) }
  const gpt = agent === 'codex' && /^(gpt-\d+(?:\.\d+)?)-(luna|terra|sol|astra)$/.exec(model)
  if (gpt) {
    return { ...base, series: gpt[1], tier: ['luna', 'terra', 'sol', 'astra'].indexOf(gpt[2]!) }
  }
  const claude = agent === 'claude' && /^claude-(haiku|sonnet|opus)-(\d+(?:-\d+)?)$/.exec(model)
  return claude
    ? {
        ...base,
        series: `claude-${claude[2]}`,
        tier: ['haiku', 'sonnet', 'opus'].indexOf(claude[1]!)
      }
    : base
}

export function tierDirection({ from, to }: ModelSwitch) {
  if (from.series !== to.series || from.tier === undefined || to.tier === undefined) {
    return 0
  }
  return Math.sign(to.tier - from.tier)
}

// Suggest a trial toward a previously used tier, never a change to a provider fallback.
export function tierSuggestion(row: ModelSwitch): 'higher' | 'lower' | null {
  const { checks } = row
  if (row.automatic || !checks.length) {
    return null
  }
  const effort = row.from.effort || row.to.effort
  if (effort && row.from.id !== row.to.id) {
    return null
  }
  const direction = effort ? effortDirection(row) : tierDirection(row)
  if (direction > 0 && checks.every((check) => check.result === 'passed')) {
    return 'lower'
  }
  if (direction < 0 && checks.length >= 2 && checks.every((check) => check.result === 'failed')) {
    return 'higher'
  }
  return null
}

// A single foreground test command only. Never infer success from prose or a shell pipeline.
function testCheck(call: NativeChatToolCallBlock): Check | null {
  if (!isCommandToolName(call.name) || call.mcpIdentity || call.taskInputShortened) {
    return null
  }
  const input = normalizeToolInput(call.input)
  if (
    input &&
    typeof input === 'object' &&
    (('run_in_background' in input && input.run_in_background) ||
      ('background' in input && input.background))
  ) {
    return null
  }
  const script = nativeChatToolCallScript(call.name, input, { requireCommandHead: true })
  const words = script && script.length <= 4096 ? posixShellWords(script) : null
  if (
    !words ||
    words.some((word) =>
      /^(?:--help|-h|--version|--setup-only|--setup-plan|-V|--listTests|--collect-only|--dry-run|--watch|--watchAll|--no-run|--showConfig|--passWithNoTests|--co|--if-present|--list|--collectonly|--ignore-scripts|--test-only)(?:=|$)/.test(
        word
      )
    )
  ) {
    return null
  }
  const name =
    /^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|(?:uv run |python3? -m )?pytest|(?:npx |pnpm exec )?(?:vitest run|jest)|(?:go|cargo) test|node --test)(?= |$)/.exec(
      words.slice(0, 4).join(' ')
    )?.[0]
  if (!name || name.split(' ').some((word, index) => word !== words[index])) {
    return null
  }
  if (
    (name === 'go test' &&
      words.some((word) => /^--?(?:c|n|exec|help|(?:test\.)?list)(?:=|$)/.test(word))) ||
    (name.endsWith('pytest') &&
      words.some((word) => /^--(?:fixtures(?:-per-test)?|markers|funcargs)(?:=|$)/.test(word))) ||
    (name.endsWith('jest') && words.some((word) => /^--clearCache(?:=|$)/.test(word)))
  ) {
    return null
  }
  if (call.endedAs) {
    return { name, result: 'unknown' }
  }
  if (call.state === 'running') {
    return { name, result: 'running' }
  }
  if (call.exitCode === 126 || call.exitCode === 127) {
    return { name, result: 'unknown' }
  }
  if (Number.isSafeInteger(call.exitCode) && (call.exitCode !== 0 || call.state === 'failed')) {
    return { name, result: 'failed' }
  }
  const passed = call.exitCode === 0 || (call.exitCode === undefined && call.commandSucceeded)
  return { name, result: call.state === 'completed' && passed ? 'passed' : 'unknown' }
}

function collectTests(row: ModelSwitch, message: NativeChatMessage) {
  for (const [index, block] of message.blocks.entries()) {
    if (block.type === 'tool-call') {
      const check = testCheck(block)
      if (check) {
        row.checks.push({ id: `${message.id}:${block.callId ?? index}`, ...check })
      }
    }
  }
}

export type SwitchSource = {
  lastPrompt?: string
  submissions: readonly AgentJournalSubmission[]
  agent: string
}

function promptEndpoint(
  agent: string,
  message: NativeChatMessage,
  key: string | undefined,
  send: AgentJournalSubmission | undefined
): Endpoint | undefined {
  const options = send?.options
  if (
    !send ||
    key === undefined ||
    send.dispatchState !== 'accepted' ||
    send.origin === 'host' ||
    send.continuesTurnItemId ||
    send.usageLimitContinuation ||
    send.source?.kind === 'agent' ||
    !options?.model ||
    message.queued ||
    message.deliveryState
  ) {
    return undefined
  }
  const current = endpoint(agent, options.model)
  const effort = agent === 'claude' ? displayedEffortLevel([], options.effort) : options.effort
  if (effort && effortRanks.has(effort)) {
    current.effort = effort
  }
  return current
}

export function modelSwitches(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  source?: SwitchSource
): ModelSwitch[] {
  const history: ModelSwitch[] = []
  const sends = new Map(
    source?.submissions.map((s) => [agentJournalSubmissionKey(s.clientMessageId), s])
  )
  let active: ModelSwitch | undefined
  let turn: string | undefined
  let previous: Endpoint | undefined
  let divider: ModelSwitch | undefined
  let gap = false
  // The first divider names the provider before it, even when the current one has changed.
  let agent = source?.agent ?? ''
  if (sends.size) {
    for (const m of messages) {
      if (m.role !== 'system' || !isRootAgentJournalItem(m)) {
        continue
      }
      const block = m.blocks.find((b) => b.type === 'text' && b.harnessSwitch)
      if (block?.type === 'text' && block.harnessSwitch) {
        agent = block.harnessSwitch.fromAgent
        break
      }
    }
  }

  function recordNotices(message: NativeChatMessage, key: string | undefined) {
    for (const block of message.blocks) {
      if (block.type !== 'text') {
        continue
      }
      if (block.presentation === 'context-cleared' || block.presentation === 'forked-from') {
        active = previous = divider = turn = undefined
        gap = true
      }
      if (!block.harnessSwitch && !block.providerFrame) {
        continue
      }
      const look = nativeChatNoticeLook(block, message.id)
      if (look.kind !== 'harness-switched' && look.kind !== 'model-fallback') {
        continue
      }
      active = divider = undefined
      const auto = look.kind === 'model-fallback'
      if (!auto) {
        agent = look.toAgent
      }
      const from = auto ? look.from : look.fromModel
      const to = auto ? look.to : look.toModel
      if (!from || !to || (from === to && (auto || look.sameAgent))) {
        previous = undefined
        gap = true
        continue
      }
      const row: ModelSwitch = {
        id: message.id,
        automatic: auto,
        at: auto ? message.timestamp : (look.changedBy?.at ?? message.timestamp),
        from: auto
          ? endpoint(look.provider, from)
          : endpoint(look.fromAgent, from, look.fromModelLabel),
        to: auto ? endpoint(look.provider, to) : endpoint(look.toAgent, to, look.toModelLabel),
        ...(gap ? { gap: true } : {}),
        checks: []
      }
      if (previous?.id === row.from.id && previous.effort) {
        row.from.effort = previous.effort
      }
      previous = undefined
      gap = false
      history.push(row)
      turn = auto || message.turnItemId ? key : undefined
      if (!auto) {
        divider = row
      }
      if (!auto || turn !== undefined) {
        active = row
      }
    }
  }

  function recordPrompt(message: NativeChatMessage, key: string | undefined) {
    const send = sends.get(message.id)
    if (send?.answeredInTurn?.via === 'steer' || message.steers) {
      return
    }
    if (key === undefined || (turn !== undefined && turn !== key)) {
      active = undefined
    }
    if (key !== undefined && key === turn && !divider) {
      return
    }
    turn = key
    const current = promptEndpoint(agent, message, key, send)
    if (!current) {
      previous = divider = undefined
      gap = true
      return
    }
    if (divider) {
      if (divider.to.id === current.id) {
        if (current.effort) {
          divider.to.effort = current.effort
        }
        previous = current
      } else {
        previous = undefined
        active = undefined
        gap = true
      }
      divider = undefined
      return
    }
    if (
      previous &&
      (previous.id !== current.id ||
        (previous.effort && current.effort && previous.effort !== current.effort))
    ) {
      active = {
        id: message.id,
        automatic: false,
        at: message.timestamp,
        from: previous,
        to: current,
        checks: [],
        ...(gap ? { gap: true } : {})
      }
      history.push(active)
      gap = false
    } else if (previous?.effort !== current.effort) {
      gap = true
    }
    previous = current
  }

  for (const [index, message] of messages.entries()) {
    if (!isRootAgentJournalItem(message)) {
      continue
    }
    const key = turnKeys[index]
    if (message.role === 'system') {
      recordNotices(message, key)
    } else if (message.role === 'user' && !message.unsent && !message.stoppedBeforeStart) {
      recordPrompt(message, key)
    } else if (active && turn !== undefined && message.role === 'assistant' && key === turn) {
      collectTests(active, message)
    }
  }
  return history
}
