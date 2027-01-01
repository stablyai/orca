import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionAtRestCommands } from '../../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
import { asJsonRecord } from '../../app-server/zcode-json-record'

const BUILTIN_ZCODE_COMMANDS: readonly AgentSessionSlashCommand[] = [
  { name: 'plan', kind: 'command', description: 'Switch to Plan mode', builtin: true },
  { name: 'default', kind: 'command', description: 'Switch to Build mode', builtin: true },
  { name: 'compact', kind: 'command', description: 'Compact conversation context', builtin: true },
  { name: 'goal', kind: 'command', description: 'Set or manage a thread goal', builtin: true }
]

export function parseZcodeSlashCommands(raw: unknown): AgentSessionSlashCommand[] {
  const byName = new Map<string, AgentSessionSlashCommand>()
  for (const cmd of BUILTIN_ZCODE_COMMANDS) {
    byName.set(cmd.name, cmd)
  }
  const entries = Array.isArray(raw) ? raw : []
  for (const item of entries) {
    const rec = asJsonRecord(item)
    if (!rec) {
      continue
    }
    const rawName = typeof rec.name === 'string' ? rec.name.replace(/^\/+/u, '').trim() : ''
    if (!rawName || byName.has(rawName)) {
      continue
    }
    const kind = rec.kind === 'skill' || rec.source === 'skill' ? 'skill' : 'command'
    const description = typeof rec.description === 'string' ? rec.description.trim() : undefined
    const argumentHint = typeof rec.argumentHint === 'string' ? rec.argumentHint.trim() : undefined
    const path = typeof rec.path === 'string' ? rec.path.trim() : undefined
    byName.set(rawName, {
      name: rawName,
      kind,
      ...(description ? { description } : {}),
      ...(argumentHint ? { argumentHint } : {}),
      ...(path ? { path } : {})
    })
  }
  return [...byName.values()]
}

export class ZcodeAtRestCommands implements StructuredAgentSessionAtRestCommands {
  read(): AgentSessionSlashCommand[] {
    return [...BUILTIN_ZCODE_COMMANDS]
  }

  onChange(): () => void {
    return () => {}
  }
}
