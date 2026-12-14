import { soulSpecialty } from '../../shared/bot-roster'

const PREFIX = 'Orca bot snapshot: '

export function openClawBotSnapshot(name: string, soul: string | null): string {
  return PREFIX + JSON.stringify({ name, purpose: soulSpecialty(soul) })
}

// ACP can append local tool and scratch-folder instructions. Only forward our single snapshot line.
export function readOpenClawBotSnapshot(text: string): string | null {
  const [line] = text.split('\n', 1)
  return line.startsWith(PREFIX) ? line : null
}
