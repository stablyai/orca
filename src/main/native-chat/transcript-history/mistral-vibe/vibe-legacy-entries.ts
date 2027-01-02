// COMPAT(vibe-session-logs): Older logs link tool results to calls by ID across separate records.
import { isVibeObject, type VibeObject } from './vibe-wire-values'

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
type LegacyToolEffect = VibeObject & { state: { status: 'completed'; outputText?: string } }

/** Vibe stores content as text; older records can hold text parts. */
function contentText(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .flatMap((part) => (isVibeObject(part) && typeof part.text === 'string' ? [part.text] : []))
      .join('\n')
  }
  return str(value)
}

function images(value: unknown): VibeObject[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.flatMap((image): VibeObject[] => {
    const source = isVibeObject(image) && isVibeObject(image.source) ? image.source : null
    if (!source || !isVibeObject(image)) {
      return []
    }
    const valid =
      (source.kind === 'inline' && typeof source.data === 'string') ||
      (source.kind === 'file' && typeof source.path === 'string')
    return valid ? [{ type: 'image', attachment: { mimeType: str(image.mime_type), source } }] : []
  })
}

function toolInput(value: unknown): unknown {
  if (typeof value !== 'string' || !value.trim()) {
    return {}
  }
  try {
    return JSON.parse(value)
  } catch {
    return { arguments: value }
  }
}

/** Rebuild the history entries Vibe's own reader projects from a `messages.jsonl` log. */
export function vibeLegacyEntries(records: readonly VibeObject[], createdAt: number): VibeObject[] {
  const entries: VibeObject[] = []
  const effects = new Map<string, LegacyToolEffect>()
  const effect = (id: string, toolName: string, input: unknown, at: number): LegacyToolEffect => {
    const entry: LegacyToolEffect = {
      id,
      createdAt: at,
      type: 'effect',
      detail: { kind: 'tool', toolName, input },
      state: { status: 'completed' }
    }
    entries.push(entry)
    return entry
  }
  records.forEach((message, index) => {
    const at = createdAt + index
    const role = message.role === undefined ? 'assistant' : message.role
    if (role === 'system' || message.context_boundary === 'compaction') {
      return
    }
    if (message.injected === true) {
      // Vibe shows only a shell command the user ran; other injected context stays hidden.
      const shell = isVibeObject(message.manual_shell) ? message.manual_shell : null
      if (shell) {
        const entry = effect(
          str(shell.operation_id) || `history:${index}:shell`,
          'shell',
          { command: str(shell.command) },
          at
        )
        entry.state.outputText = contentText(message.content)
      }
      return
    }
    if (role === 'user') {
      const content = [
        ...(contentText(message.input_text ?? message.content)
          ? [{ type: 'text', text: contentText(message.input_text ?? message.content) }]
          : []),
        ...images(message.images)
      ]
      entries.push({
        id: str(message.message_id) || `history:${index}:user`,
        createdAt: at,
        type: 'message',
        role: 'user',
        content
      })
      return
    }
    if (role === 'assistant') {
      const reasoning = contentText(message.reasoning_content)
      if (reasoning) {
        entries.push({
          id: str(message.reasoning_message_id) || `history:${index}:reasoning`,
          createdAt: at,
          type: 'reasoning',
          text: reasoning
        })
      }
      const content = contentText(message.content)
      if (content) {
        entries.push({
          id: str(message.message_id) || `history:${index}:assistant`,
          createdAt: at,
          type: 'message',
          role: 'assistant',
          content: [{ type: 'text', text: content }]
        })
      }
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls.filter(isVibeObject) : []
      calls.forEach((call, position) => {
        const fn = isVibeObject(call.function) ? call.function : {}
        const id = str(call.id) || `history:${index}:effect:${position}`
        effects.set(id, effect(id, str(fn.name) || 'unknown', toolInput(fn.arguments), at))
      })
      return
    }
    if (role === 'tool') {
      const id = str(message.tool_call_id)
      const target =
        effects.get(id) ??
        effect(id || `history:${index}:effect`, str(message.name) || 'tool', {}, at)
      target.state.outputText = contentText(message.content)
    }
  })
  return entries
}

/** Counts the user, assistant and tool messages `vibeLegacyEntries` yields, without keeping the log. */
export function createVibeLegacyMessageCounter() {
  let messages = 0
  const effects: { output: boolean }[] = []
  const calls = new Map<string, { output: boolean }>()
  const effect = (output = false) => {
    const entry = { output }
    effects.push(entry)
    return entry
  }
  return {
    add(message: VibeObject, index: number): void {
      const role = message.role === undefined ? 'assistant' : message.role
      if (role === 'system' || message.context_boundary === 'compaction') {
        return
      }
      if (message.injected === true) {
        if (isVibeObject(message.manual_shell)) {
          effect(Boolean(contentText(message.content)))
        }
      } else if (role === 'user') {
        if (contentText(message.input_text ?? message.content) || images(message.images).length) {
          messages++
        }
      } else if (role === 'assistant') {
        if (contentText(message.content)) {
          messages++
        }
        const toolCalls = Array.isArray(message.tool_calls)
          ? message.tool_calls.filter(isVibeObject)
          : []
        toolCalls.forEach((call, position) => {
          calls.set(str(call.id) || `history:${index}:effect:${position}`, effect())
        })
      } else if (role === 'tool') {
        const target = calls.get(str(message.tool_call_id)) ?? effect()
        target.output = Boolean(contentText(message.content))
      }
    },
    // A tool call lists once, and once more when it has a result.
    count: () => messages + effects.length + effects.filter((entry) => entry.output).length
  }
}
