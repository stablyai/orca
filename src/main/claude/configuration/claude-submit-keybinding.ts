import { AGENT_PROMPT_SUBMIT } from '#shared/agent-launch/startup/agent-prompt-injection'
import { isPlainRecord } from '#shared/validation/plain-record'

const MODIFIER_BITS: Readonly<Record<string, number>> = {
  shift: 1,
  alt: 2,
  opt: 2,
  option: 2,
  meta: 2,
  ctrl: 4,
  control: 4,
  cmd: 8,
  command: 8,
  super: 8,
  win: 8
}
const NAMED_KEY_CODES: Readonly<Record<string, number>> = {
  enter: 13,
  return: 13,
  tab: 9,
  space: 32
}

/** A one-key chord as kitty CSI-u bytes, which Claude reads whatever keyboard mode is on. */
function chordInput(chord: string): string | null {
  const parts = chord.trim().toLowerCase().split('+')
  const key = parts.pop() ?? ''
  const code = NAMED_KEY_CODES[key] ?? (/^[!-~]$/.test(key) ? key.charCodeAt(0) : undefined)
  let modifiers = 0
  for (const part of parts) {
    const bit = MODIFIER_BITS[part]
    if (bit === undefined) {
      return null
    }
    modifiers |= bit
  }
  if (code === undefined) {
    return null
  }
  if (modifiers === 0) {
    // An unmodified printable key would be typed into the prompt.
    return code === 13 ? AGENT_PROMPT_SUBMIT : null
  }
  return `\x1b[${code};${modifiers + 1}u`
}

/** The bytes that submit Claude's prompt under this keybindings.json; Enter unless it was rebound. */
export function claudeSubmitInput(keybindings: string): string {
  let config: unknown
  try {
    // Strict like Claude, which ignores a file with comments and keeps Enter.
    config = JSON.parse(keybindings)
  } catch {
    return AGENT_PROMPT_SUBMIT
  }
  if (!isPlainRecord(config) || !Array.isArray(config.bindings)) {
    return AGENT_PROMPT_SUBMIT
  }
  const actions = new Map<string, unknown>([[AGENT_PROMPT_SUBMIT, 'chat:submit']])
  for (const block of config.bindings) {
    if (!isPlainRecord(block) || !isPlainRecord(block.bindings)) {
      return AGENT_PROMPT_SUBMIT
    }
    if (block.context !== 'Chat' && block.context !== 'Global') {
      continue
    }
    for (const [chord, action] of Object.entries(block.bindings)) {
      const input = chordInput(chord)
      if (input) {
        actions.set(input, action)
      }
    }
  }
  if (actions.get(AGENT_PROMPT_SUBMIT) === 'chat:submit') {
    return AGENT_PROMPT_SUBMIT
  }
  return [...actions].find(([, action]) => action === 'chat:submit')?.[0] ?? AGENT_PROMPT_SUBMIT
}
