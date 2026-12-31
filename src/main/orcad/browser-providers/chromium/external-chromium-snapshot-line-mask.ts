import { PASSWORD_VALUE_MASK } from '../../../browser/cdp/snapshots/password-ax-mask'

export const ANY_BULLET = /[\u2022\u25CF\u25E6\u25A0]/

const CONTROL_BULLET_LINE =
  /^([ \t]*(?:- )?([A-Za-z][A-Za-z0-9_-]*)(?: "(?:[^"\\\n]|\\.)*")?)((?: (?:\[[^\]\n]*\]|[a-z-]+="(?:[^"\\\n]|\\.)*"))*)(: )([\u2022\u25CF\u25E6\u25A0]+)([ \t]*)$/
const STATIC_TEXT_BULLET_LINE =
  /^([ \t]*(?:- )?(?:StaticText|InlineTextBox) ")([\u2022\u25CF\u25E6\u25A0]+)("[ \t]*)$/
const BRACKET_REF_TOKEN = /\[[^\]\n]*\bref=(e\d+)\b[^\]\n]*\]/
const REFLESS_INPUT_ROLES = new Set(['textbox', 'combobox', 'searchbox'])

// Bounded check run only when a snapshot contains a ref-less non-input bullet line (e.g. `<input type="password" role="img">`).
export const HAS_FILLED_CUSTOM_ROLE_PASSWORD_SCRIPT = `(() => {
  const MAX_FRAMES = 16, MAX_NODES = 1000;
  let frames = 0, nodes = 0;
  const checkRoot = (root) => {
    if (!root) return false;
    const walker = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.nextNode(); el; el = walker.nextNode()) {
      if (++nodes > MAX_NODES) return true;
      if (el.localName === 'input' && el.type === 'password' && typeof el.value === 'string' && el.value.length > 0 && el.getAttribute('role')) {
        return true;
      }
      if (el.shadowRoot && checkRoot(el.shadowRoot)) return true;
    }
    return false;
  };
  const visitWin = (win) => {
    if (++frames > MAX_FRAMES) return true;
    try {
      if (checkRoot(win.document?.documentElement)) return true;
    } catch {
      return true;
    }
    let childCount = 0;
    try { childCount = win.frames.length; } catch { return true; }
    for (let i = 0; i < childCount; i += 1) {
      if (visitWin(win.frames[i])) return true;
    }
    return false;
  };
  return visitWin(window);
})()`

type LineParts = {
  diffPrefix: string
  body: string
  indent: number
  isRemovedDiffLine: boolean
  isDiffHeader: boolean
}

function splitLine(line: string, unifiedDiff: boolean): LineParts {
  if (unifiedDiff) {
    if (
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('@@ ') ||
      line.startsWith('\\ ')
    ) {
      return { diffPrefix: '', body: line, indent: 0, isRemovedDiffLine: false, isDiffHeader: true }
    }
    const lead = line[0]
    const diffPrefix = lead === ' ' || lead === '+' || lead === '-' ? lead : ''
    const body = diffPrefix ? line.slice(1) : line
    let indent = 0
    while (indent < body.length && (body[indent] === ' ' || body[indent] === '\t')) {
      indent += 1
    }
    return {
      diffPrefix,
      body,
      indent,
      isRemovedDiffLine: diffPrefix === '-',
      isDiffHeader: false
    }
  }
  const hasDiffPrefix =
    line.startsWith('+ ') ||
    (line.startsWith('- ') &&
      line.length > 2 &&
      (line[2] === ' ' || line[2] === '\t' || line[2] === '-'))
  const diffPrefix = hasDiffPrefix ? line.slice(0, 2) : ''
  const body = hasDiffPrefix ? line.slice(2) : line
  let indent = 0
  while (indent < body.length && (body[indent] === ' ' || body[indent] === '\t')) {
    indent += 1
  }
  return {
    diffPrefix,
    body,
    indent,
    isRemovedDiffLine: false,
    isDiffHeader: false
  }
}

function extractRefFromAttributes(attributeSection: string): string | undefined {
  return BRACKET_REF_TOKEN.exec(attributeSection)?.[1]
}

// Single O(N) forward pass: tracks active candidate controls by indent so nested lines never rescan.
export function collectSnapshotPasswordCandidates(
  lines: readonly string[],
  options: { unifiedDiff?: boolean } = {}
): {
  hasAnyCandidate: boolean
  hasReflessNonInput: boolean
  refsToCheck: string[]
} {
  const unifiedDiff = options.unifiedDiff === true
  let hasAnyCandidate = false
  let hasReflessNonInput = false
  const refsToCheck: string[] = []
  const seen = new Set<string>()
  const pending: {
    indent: number
    ref: string | undefined
    isReflessNonInput: boolean
    isRemovedDiffLine: boolean
    recorded: boolean
  }[] = []

  const record = (entry: (typeof pending)[number]): void => {
    if (entry.recorded) {
      return
    }
    entry.recorded = true
    hasAnyCandidate = true
    // Removed diff lines come from the prior snapshot, so they fail closed without live probing.
    if (entry.isRemovedDiffLine) {
      return
    }
    if (entry.isReflessNonInput) {
      hasReflessNonInput = true
    } else if (entry.ref && !seen.has(entry.ref)) {
      seen.add(entry.ref)
      refsToCheck.push(entry.ref)
    }
  }

  for (const line of lines) {
    const { body, indent, isRemovedDiffLine, isDiffHeader } = splitLine(line, unifiedDiff)
    if (isDiffHeader) {
      pending.length = 0
      continue
    }
    while (true) {
      const top = pending.at(-1)
      if (!top || indent > top.indent) {
        break
      }
      pending.pop()
    }
    if (!ANY_BULLET.test(body)) {
      continue
    }
    const parent = pending.at(-1)
    if (parent) {
      const childMatch = STATIC_TEXT_BULLET_LINE.exec(body)
      if (childMatch && childMatch[2] !== PASSWORD_VALUE_MASK) {
        record(parent)
      }
    }
    const match = CONTROL_BULLET_LINE.exec(body)
    if (!match) {
      continue
    }
    const role = match[2].toLowerCase()
    const ref = extractRefFromAttributes(match[3])
    const entry = {
      indent,
      ref,
      isReflessNonInput: !ref && !REFLESS_INPUT_ROLES.has(role),
      isRemovedDiffLine,
      recorded: false
    }
    if (match[5] !== PASSWORD_VALUE_MASK) {
      record(entry)
    }
    pending.push(entry)
  }
  return { hasAnyCandidate, hasReflessNonInput, refsToCheck }
}

export function applySnapshotPasswordMaskToLines(
  lines: readonly string[],
  passwordRefs: ReadonlySet<string>,
  unverifiedRefs: ReadonlySet<string>,
  maskReflessNonInput: boolean,
  options: { unifiedDiff?: boolean; failClosedAll?: boolean } = {}
): string[] {
  const unifiedDiff = options.unifiedDiff === true
  const failClosedAll = options.failClosedAll === true
  let activePasswordIndent: number | null = null
  return lines.map((line) => {
    const { diffPrefix, body, indent, isRemovedDiffLine, isDiffHeader } = splitLine(
      line,
      unifiedDiff
    )
    if (isDiffHeader) {
      activePasswordIndent = null
      return line
    }
    if (activePasswordIndent !== null && indent <= activePasswordIndent) {
      activePasswordIndent = null
    }
    if (activePasswordIndent !== null) {
      const childMatch = STATIC_TEXT_BULLET_LINE.exec(body)
      return childMatch && childMatch[2] !== PASSWORD_VALUE_MASK
        ? `${diffPrefix}${childMatch[1]}${PASSWORD_VALUE_MASK}${childMatch[3]}`
        : line
    }
    if (!ANY_BULLET.test(body)) {
      return line
    }
    const match = CONTROL_BULLET_LINE.exec(body)
    if (!match) {
      return line
    }
    const role = match[2].toLowerCase()
    const ref = extractRefFromAttributes(match[3])
    const shouldMask =
      failClosedAll || isRemovedDiffLine
        ? true
        : ref
          ? passwordRefs.has(ref) || unverifiedRefs.has(ref)
          : REFLESS_INPUT_ROLES.has(role) || maskReflessNonInput
    if (!shouldMask) {
      return line
    }
    activePasswordIndent = indent
    return match[5] === PASSWORD_VALUE_MASK
      ? line
      : `${diffPrefix}${match[1]}${match[3]}${match[4]}${PASSWORD_VALUE_MASK}${match[6]}`
  })
}
