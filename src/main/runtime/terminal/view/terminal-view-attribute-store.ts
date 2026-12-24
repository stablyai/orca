/** Cache global renderer color/cursor attributes; per-pane font zoom does not affect them.
 * Before first push, hidden OSC 4/12 and ?996n queries stay silent. Current PTY owners answer OSC 10/11 from viewer colors.
 * One IPC hop bounds staleness; renderer-owned 2031/997 flips correct subscribed TUIs. */
import {
  terminalViewAttributesEqual,
  validateTerminalViewAttributes,
  terminalViewColorQueryReplyColors,
  type TerminalViewAttributes
} from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import type { TerminalOscColorQueryReplyColors } from '../../../../shared/terminal/protocol/queries/terminal-osc-color-reply'
import {
  colorQueryReplyColorsEqual,
  normalizeColorQueryReplyColors,
  sameThemeColors,
  type PtyOwnerLauncherTheme,
  type PtyOwnerLauncherThemes
} from '../../../../shared/terminal/pty/ingress/pty-owner-color-query-colors'

// IPC stores shared attributes; runtime emulators read them at reply time.
let currentAttributes: TerminalViewAttributes | null = null

// All panes share viewer colors; use this host's window, or paired-client push on a headless host.
let pairedViewerColors: TerminalOscColorQueryReplyColors | null = null
let pairedAttributes: TerminalViewAttributes | null = null
let seedColors: TerminalOscColorQueryReplyColors | null = null
let viewerColorsListener: ((colors: TerminalOscColorQueryReplyColors) => void) | null = null

// Each connected paired client's latest theme: the PTYs it pinned answer with it, not with the last pusher's.
const pairedClientThemes = new Map<string, PtyOwnerLauncherTheme>()
let pairedClientThemesListener: ((themes: PtyOwnerLauncherThemes) => void) | null = null

// Push to existing emulators too: replay-guarded cursor options and OSC overlay reset on changed themes.
type TerminalViewAttributesApplier = (attributes: TerminalViewAttributes) => void
const pushAppliers = new Set<TerminalViewAttributesApplier>()

export function registerTerminalViewAttributesApplier(
  applier: TerminalViewAttributesApplier
): void {
  pushAppliers.add(applier)
}

/** Accept validated IPC attributes; replies use the latest changed push. */
export function setTerminalViewAttributes(attributes: TerminalViewAttributes): void {
  // Renderer dedupe is per-process; identical reload/activation pushes are not theme applies and must not wipe OSC SET overlays.
  if (currentAttributes && terminalViewAttributesEqual(currentAttributes, attributes)) {
    return
  }
  const before = getTerminalViewerColors()
  currentAttributes = attributes
  for (const applier of pushAppliers) {
    applier(attributes)
  }
  notifyIfViewerColorsChanged(before)
}

/** What hidden PTYs answer OSC 4/12 and ?996n with: this host's window, else a paired client's. */
export function getTerminalViewAttributes(): TerminalViewAttributes | null {
  return currentAttributes ?? pairedAttributes
}

/** A paired client's full appearance; a host window's own push wins. */
export function setPairedViewAttributes(attributes: TerminalViewAttributes): void {
  if (pairedAttributes && terminalViewAttributesEqual(pairedAttributes, attributes)) {
    return
  }
  pairedAttributes = attributes
  if (currentAttributes) {
    return
  }
  for (const applier of pushAppliers) {
    applier(attributes)
  }
}

export function getTerminalViewColorQueryReplyColors(): TerminalOscColorQueryReplyColors | null {
  return currentAttributes ? terminalViewColorQueryReplyColors(currentAttributes) : null
}

/** The colours OSC 10/11 answer with on this host: its own window, else a paired client, else
 *  the saved theme. */
export function getTerminalViewerColors(): TerminalOscColorQueryReplyColors | null {
  return getTerminalViewColorQueryReplyColors() ?? pairedViewerColors ?? seedColors
}

/** A paired client's theme, from terminal.setViewerColors or the colours on terminal.create. */
export function setPairedViewerColors(colors: TerminalOscColorQueryReplyColors): void {
  const before = getTerminalViewerColors()
  pairedViewerColors = colors
  // A colours-only pusher (an older client) has no palette; another client's would contradict these colours.
  if (
    pairedAttributes &&
    !sameThemeColors(terminalViewColorQueryReplyColors(pairedAttributes), colors)
  ) {
    pairedAttributes = null
  }
  notifyIfViewerColorsChanged(before)
}

/** A paired client's own theme, from its terminal.setViewerColors pushes and pinning creates. */
export function setPairedClientTheme(
  clientKey: string,
  colors: TerminalOscColorQueryReplyColors,
  attributes: TerminalViewAttributes | null
): void {
  // A colours-only push (an older client) has no palette; one for another theme would contradict the colours.
  const palette =
    attributes && sameThemeColors(terminalViewColorQueryReplyColors(attributes), colors)
      ? attributes
      : undefined
  const previous = pairedClientThemes.get(clientKey)
  if (
    previous &&
    colorQueryReplyColorsEqual(previous.colors, colors) &&
    (previous.attributes && palette
      ? terminalViewAttributesEqual(previous.attributes, palette)
      : previous.attributes === palette)
  ) {
    return
  }
  pairedClientThemes.set(clientKey, { colors, ...(palette ? { attributes: palette } : {}) })
  pairedClientThemesListener?.(getPairedClientThemes())
}

/** A departed client's pinned PTYs fall back to the host-wide theme. */
export function forgetPairedClientTheme(clientKey: string): void {
  if (pairedClientThemes.delete(clientKey)) {
    pairedClientThemesListener?.(getPairedClientThemes())
  }
}

export function getPairedClientThemes(): PtyOwnerLauncherThemes {
  return Object.fromEntries(pairedClientThemes)
}

/** One listener: the PTY IPC layer forwards every change to the PTY owners. */
export function setPairedClientThemesListener(
  listener: ((themes: PtyOwnerLauncherThemes) => void) | null
): void {
  pairedClientThemesListener = listener
}

/** The paired client behind a create; its request signal aborts when that client's connection closes. */
export type PairedColorClient = { key: string; signal?: AbortSignal }

/** Spawn args that pin a paired creator's theme to its new PTY, whose owner then answers every theme query with
 *  that creator's current theme. */
export type PairedLauncherSpawnArgs = {
  launcherColorQueryReplies?: TerminalOscColorQueryReplyColors
  launcherViewAttributes?: TerminalViewAttributes
  launcherColorKey?: string
}

/** Admit a create RPC's theme without pushing host-wide appearance to existing emulators.
 *  Seed headless paired colours once for older clients; pin to the creator whenever the host-wide theme differs. */
export function admitPairedCreateColors(create: {
  terminalColorQueryReplies?: unknown
  /** Unvalidated wire value: the creator's palette and cursor. */
  terminalViewAttributes?: unknown
  colorClient?: PairedColorClient
}): PairedLauncherSpawnArgs {
  const colors = normalizeColorQueryReplyColors(create.terminalColorQueryReplies)
  // A create that outlived its client's connection would re-add the theme its disconnect just forgot.
  const clientKey = create.colorClient?.signal?.aborted ? undefined : create.colorClient?.key
  if (!colors) {
    return {}
  }
  const candidate = validateTerminalViewAttributes(create.terminalViewAttributes)
  // A palette for another theme would contradict these colours; an older creator sends none.
  const attributes =
    candidate && sameThemeColors(terminalViewColorQueryReplyColors(candidate), colors)
      ? candidate
      : null
  if (!currentAttributes && !pairedViewerColors) {
    setPairedViewerColors(colors)
  }
  // A host without a palette cannot vouch for the creator's, so its PTY stays bound to the creator: another viewer's
  // later push must not take over its replies.
  const hostMatchesCreate =
    !currentAttributes &&
    pairedViewerColors !== null &&
    sameThemeColors(pairedViewerColors, colors) &&
    (!attributes ||
      (pairedAttributes !== null && terminalViewAttributesEqual(pairedAttributes, attributes)))
  // A creator that cannot be followed would freeze its PTY on this theme; the host-wide one keeps moving.
  if (hostMatchesCreate || !clientKey) {
    return {}
  }
  // Pushes are authoritative: a create's colours can be older (taken at pane mount, or replayed).
  if (!pairedClientThemes.has(clientKey)) {
    setPairedClientTheme(clientKey, colors, attributes)
  }
  return {
    launcherColorQueryReplies: colors,
    ...(attributes ? { launcherViewAttributes: attributes } : {}),
    launcherColorKey: clientKey
  }
}

/** The saved theme, answering until a viewer reports its colours. */
export function seedTerminalViewerColors(colors: TerminalOscColorQueryReplyColors): void {
  const before = getTerminalViewerColors()
  seedColors = colors
  notifyIfViewerColorsChanged(before)
}

function notifyIfViewerColorsChanged(before: TerminalOscColorQueryReplyColors | null): void {
  const colors = getTerminalViewerColors()
  if (colors && !colorQueryReplyColorsEqual(before, colors)) {
    viewerColorsListener?.(colors)
  }
}

/** One listener: the PTY IPC layer re-installs it on macOS re-activation. */
export function setTerminalViewerColorsListener(
  listener: ((colors: TerminalOscColorQueryReplyColors) => void) | null
): void {
  viewerColorsListener = listener
}

/** Test seam: reset module state between tests. */
export function _resetTerminalViewAttributesForTest(): void {
  currentAttributes = null
  pushAppliers.clear()
  pairedViewerColors = null
  pairedAttributes = null
  seedColors = null
  viewerColorsListener = null
  pairedClientThemes.clear()
  pairedClientThemesListener = null
}
