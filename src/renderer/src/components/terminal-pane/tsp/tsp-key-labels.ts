// TSP key names (`ctrl`, `enter`, `up`, `ctrl+c`) → platform keycap labels.

const MAC_LABELS: Readonly<Record<string, string>> = {
  ctrl: '⌃',
  control: '⌃',
  alt: '⌥',
  option: '⌥',
  shift: '⇧',
  meta: '⌘',
  cmd: '⌘',
  super: '⌘',
  enter: '↩',
  return: '↩',
  backspace: '⌫',
  delete: '⌦',
  tab: '⇥',
  escape: 'Esc',
  esc: 'Esc'
}

const OTHER_LABELS: Readonly<Record<string, string>> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  meta: 'Super',
  cmd: 'Super',
  super: 'Super',
  enter: 'Enter',
  return: 'Enter',
  backspace: 'Backspace',
  delete: 'Del',
  tab: 'Tab',
  escape: 'Esc',
  esc: 'Esc'
}

const SHARED_LABELS: Readonly<Record<string, string>> = {
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  space: 'Space',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  home: 'Home',
  end: 'End',
  insert: 'Ins'
}

// Maps, so a key like `__proto__` finds no inherited property.
const MAC_KEY_LABELS = new Map(Object.entries({ ...SHARED_LABELS, ...MAC_LABELS }))
const OTHER_KEY_LABELS = new Map(Object.entries({ ...SHARED_LABELS, ...OTHER_LABELS }))

export function tspIsMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
}

/** One key's cap label (`alt` → `⌥` on Mac, `Alt` elsewhere; `x` → `X`). */
export function tspKeyLabel(key: string, isMac = tspIsMacPlatform()): string {
  const lower = key.toLowerCase()
  const label = (isMac ? MAC_KEY_LABELS : OTHER_KEY_LABELS).get(lower)
  if (label) {
    return label
  }
  return key.length === 1 || /^f\d{1,2}$/i.test(key) ? key.toUpperCase() : key
}

/** A `kbd` node's caps: each entry may itself be a chord (`ctrl+c`); a lone `+` stays a key. */
export function tspKeyCaps(keys: readonly string[]): string[] {
  const caps: string[] = []
  for (const entry of keys) {
    if (entry === '+' || !entry.includes('+')) {
      caps.push(entry)
      continue
    }
    const parts = entry.split('+')
    for (let index = 0; index < parts.length; index++) {
      // `ctrl++`: the empty part after a `+` separator is the `+` key itself.
      if (parts[index] === '' && index === parts.length - 1 && index > 0) {
        caps.push('+')
      } else if (parts[index] !== '') {
        caps.push(parts[index])
      }
    }
  }
  return caps
}
