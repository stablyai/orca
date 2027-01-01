import type {
  NativeChatMessage,
  NativeChatToolCallBlock
} from '#shared/native-chat/native-chat-types'
import { nativeChatNoticeLook } from '#shared/native-chat/transcript/notices/native-chat-notice'
import { harnessSwitchModelLabel } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import { nativeChatToolCallScript } from '#shared/native-chat/tools/native-chat-tool-call-script'
import { posixShellWords } from '#shared/native-chat/tools/native-chat-tool-preview-prefix'
import { normalizeToolInput } from '#shared/native-chat/tools/native-chat-tool-summary'
import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'

type Endpoint = { id: string; label: string; series?: string; tier?: number }
type Check = { name: string; result: 'unknown' | 'failed' | 'passed' | 'running' }
export type ModelSwitch = {
  id: string
  at: number | null
  automatic: boolean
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
  const direction = tierDirection(row)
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
  const script = nativeChatToolCallScript(call.name, input)
  const words = script && script.length <= 4096 ? posixShellWords(script) : null
  if (
    !words ||
    words.some((word) =>
      /^(?:--help|-h|--version|-V|--listTests|--collect-only|--dry-run|--watch|--watchAll|--no-run|--showConfig|--passWithNoTests|--co|--if-present|--list|--collectonly|--ignore-scripts|--test-only)(?:=|$)/.test(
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
  // A quoted executable can be a PowerShell string expression, even inside a pwsh launch.
  // Require a bare command head but allow quoted arguments.
  if (
    !name ||
    !script ||
    !/^[a-z]/.test(script.trimStart()) ||
    name.split(' ').some((word, index) => word !== words[index])
  ) {
    return null
  }
  if (
    name === 'go test' &&
    words.some((word) => /^--?(?:c|n|exec|(?:test\.)?list)(?:=|$)/.test(word))
  ) {
    return null
  }
  if (call.endedAs) {
    return { name, result: 'unknown' }
  }
  if (call.state === 'running') {
    return { name, result: 'running' }
  }
  if (call.state === 'failed' || (Number.isSafeInteger(call.exitCode) && call.exitCode !== 0)) {
    return { name, result: 'failed' }
  }
  return { name, result: call.state === 'completed' && call.exitCode === 0 ? 'passed' : 'unknown' }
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

export function modelSwitches(
  messages: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): ModelSwitch[] {
  const history: ModelSwitch[] = []
  let active: ModelSwitch | undefined
  let turn: string | undefined
  for (const [index, message] of messages.entries()) {
    if (!isRootAgentJournalItem(message)) {
      continue
    }
    const key = turnKeys[index]
    if (message.role === 'system') {
      for (const block of message.blocks) {
        if (block.type !== 'text') {
          continue
        }
        if (block.presentation === 'context-cleared' || block.presentation === 'forked-from') {
          active = undefined
        }
        if (!block.harnessSwitch && !block.providerFrame) {
          continue
        }
        const look = nativeChatNoticeLook(block, message.id)
        if (look.kind !== 'harness-switched' && look.kind !== 'model-fallback') {
          continue
        }
        active = undefined
        const auto = look.kind === 'model-fallback'
        const from = auto ? look.from : look.fromModel
        const to = auto ? look.to : look.toModel
        if (!from || !to || (from === to && (auto || look.sameAgent))) {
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
          checks: []
        }
        history.push(row)
        // A manual divider precedes the next prompt. A provider reroute belongs to its own turn.
        turn = auto || message.turnItemId ? key : undefined
        if (!auto || turn !== undefined) {
          active = row
        }
      }
    } else if (
      active &&
      message.role === 'user' &&
      !message.unsent &&
      !message.stoppedBeforeStart
    ) {
      if (key === undefined || (turn !== undefined && key !== turn)) {
        active = undefined
      } else {
        turn = key
      }
    } else if (active && turn !== undefined && message.role === 'assistant' && key === turn) {
      collectTests(active, message)
    }
  }
  return history
}
