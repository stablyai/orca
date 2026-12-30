import type { Terminal } from '@xterm/xterm'

// Keep preferences available while the addon is still loading, without eagerly importing it.
type Preference = { value: string; sequences: string[] }
const preferences = new WeakMap<Terminal, Preference>()

export function extraLigaturesFor(terminal: Terminal): Preference {
  let preference = preferences.get(terminal)
  if (!preference) {
    preference = { value: '', sequences: [] }
    preferences.set(terminal, preference)
  }
  return preference
}

export function setExtraLigatures(terminal: Terminal, value: string | undefined): void {
  const next = typeof value === 'string' ? value.slice(0, 128) : ''
  const preference = extraLigaturesFor(terminal)
  if (preference.value === next) {
    return
  }
  preference.value = next
  preference.sequences = next
    .split(/\s+/)
    .filter((part) => /^[!-~]{2,5}$/.test(part))
    .sort((a, b) => b.length - a.length)
  terminal.refresh(0, terminal.rows - 1)
}
