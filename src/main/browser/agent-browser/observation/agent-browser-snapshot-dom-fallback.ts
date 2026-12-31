import type { WebContents } from 'electron'
import type { BrowserSnapshotOptions } from '#shared/rpc-contract/browser/browser-observation-params'
import type { BrowserSnapshotResult } from '#shared/browser/runtime/runtime-browser-contracts'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { BrowserError } from '../../browser-error'
import { readRemoteCliAdmittedPage } from '../../routing/input-ownership/remote-cli-page-admission'
import { SNAPSHOT_DOM_FALLBACK_PROBE_SCRIPT } from './agent-browser-snapshot-dom-fallback-script'
import { ellipsizeCodeUnits } from '#shared/text/surrogate-safe-text-slice'
import { isPlainRecord } from '#shared/validation/plain-record'

// Clear of Electron's 999, extension worlds, and 1207/1208/1998/1999 already used in Orca.
const SNAPSHOT_DOM_FALLBACK_WORLD_ID = 1_209
const DOM_FALLBACK_TIMEOUT_MS = 500
const MAX_FALLBACK_ITEMS = 50
const MAX_LABEL_CHARS = 80
const MAX_SELECTOR_CHARS = 200
const MAX_SELECTOR_SEGMENTS = 16
// Non-backtracking per-segment allowlist: safe inside a quoted CLI argument, never `--` or `$()`/backticks.
const SAFE_SELECTOR_SEGMENT =
  /^(?:#[a-zA-Z][a-zA-Z0-9_-]{0,40}|[a-zA-Z][a-zA-Z0-9_-]{0,40}(?:\.[a-zA-Z][a-zA-Z0-9_-]{0,40}|:nth-of-type\(\d{1,6}\))?)$/

export type SnapshotDomFallbackItem = {
  label: string
  selector: string
  kind?: 'anchor' | 'container'
}

export type SnapshotDomFallbackProbeResult = {
  items: SnapshotDomFallbackItem[]
  overflowCount: number
}

export {
  extractBatchSteps,
  parseBatchStepTokens,
  resolveBatchOutcomeTokens,
  resolvePassthroughFrameScopeEffect
} from './agent-browser-passthrough-frame-scope'

export function buildSnapshotDomFallbackExpression(options: BrowserSnapshotOptions): string {
  const maxDepth = typeof options.depth === 'number' && options.depth > 0 ? options.depth : 0
  return `(${SNAPSHOT_DOM_FALLBACK_PROBE_SCRIPT})(${JSON.stringify(options.selector ?? '')}, ${MAX_FALLBACK_ITEMS}, ${MAX_LABEL_CHARS}, ${MAX_SELECTOR_CHARS}, ${maxDepth})`
}

export function formatSnapshotDomFallbackText(
  snapshot: string,
  probe: SnapshotDomFallbackProbeResult
): string | undefined {
  if (probe.items.length === 0) {
    return undefined
  }
  const namedClickableContainerCounts = countNamedClickableContainerRefs(snapshot)
  const filtered: SnapshotDomFallbackItem[] = []
  for (const item of probe.items) {
    const selector = sanitizeSelector(item.selector)
    if (!selector) {
      continue
    }
    const label = sanitizeLabel(item.label)
    // Only skip interactive container fallbacks already surfaced with a label and ref (e.g. `snapshot -i`).
    if (item.kind === 'container' && label.length > 0) {
      const remaining = namedClickableContainerCounts.get(label) ?? 0
      if (remaining > 0) {
        namedClickableContainerCounts.set(label, remaining - 1)
        continue
      }
    }
    filtered.push({ label, selector, kind: item.kind })
  }
  if (filtered.length === 0) {
    return undefined
  }
  const lines = [
    'Additional clickable DOM items (no accessibility ref; use --selector):',
    ...filtered.map((item) =>
      item.label
        ? `- "${escapeSnapshotQuotes(item.label)}" [selector="${item.selector}"]`
        : `- [selector="${item.selector}"]`
    )
  ]
  if (probe.overflowCount > 0) {
    lines.push(
      `... and ${probe.overflowCount} more clickable DOM ${probe.overflowCount === 1 ? 'item' : 'items'} without accessibility refs`
    )
  }
  return lines.join('\n')
}

export function formatSnapshotDomFallbackSection(
  snapshot: string,
  probe: SnapshotDomFallbackProbeResult
): string {
  const suffix = formatSnapshotDomFallbackText(snapshot, probe)
  if (!suffix) {
    return snapshot
  }
  return snapshot.length > 0 ? `${snapshot}\n\n${suffix}` : suffix
}

export function applySnapshotDomFallback(
  snapshot: BrowserSnapshotResult['snapshot'],
  rawProbe: unknown,
  options: BrowserSnapshotOptions = {}
): { snapshot: BrowserSnapshotResult['snapshot']; domFallback?: string } {
  if (!supportsDomFallback(snapshot, options)) {
    return { snapshot }
  }
  const parsed = parseProbeResult(rawProbe)
  if (!parsed || parsed.items.length === 0) {
    return { snapshot }
  }
  if (typeof snapshot === 'string') {
    return { snapshot: formatSnapshotDomFallbackSection(snapshot, parsed) }
  }
  if (snapshot.kind === 'full') {
    // Keep `--full` snapshot.tree byte-identical to agent-browser's --delta revision baseline.
    const domFallback = formatSnapshotDomFallbackText(snapshot.tree, parsed)
    return domFallback ? { snapshot, domFallback } : { snapshot }
  }
  return { snapshot }
}

/** Appends missed clickable href-less/icon-only DOM items (with safe CSS selectors) to a non-delta full snapshot. */
export async function enrichSnapshotWithDomInteractiveFallback(
  wc: WebContents,
  snapshot: BrowserSnapshotResult['snapshot'],
  options: BrowserSnapshotOptions,
  { skip = false, isStale }: { skip?: boolean; isStale?: () => boolean } = {}
): Promise<{ snapshot: BrowserSnapshotResult['snapshot']; domFallback?: string }> {
  if (skip || !supportsDomFallback(snapshot, options)) {
    return { snapshot }
  }
  // Skip while main frame is loading so Electron never queues deferred script work past the timeout.
  if (
    wc.isDestroyed() ||
    wc.isLoadingMainFrame() ||
    typeof wc.executeJavaScriptInIsolatedWorld !== 'function'
  ) {
    return { snapshot }
  }
  const urlBefore = wc.getURL()
  const code = buildSnapshotDomFallbackExpression(options)
  let raw: unknown
  try {
    raw = await readRemoteCliAdmittedPage(wc.id, () =>
      withTimeout(
        wc
          .executeJavaScriptInIsolatedWorld(SNAPSHOT_DOM_FALLBACK_WORLD_ID, [{ code }])
          .catch(() => null),
        DOM_FALLBACK_TIMEOUT_MS,
        null
      )
    )
  } catch (error) {
    // Admission/revocation refusals must propagate; only benign DOM evaluation failures fall back.
    if (error instanceof BrowserError) {
      throw error
    }
    return { snapshot }
  }
  // Discard DOM probe if the document reloaded or navigated while reading, so refs and selectors never mix two documents.
  if (wc.isDestroyed() || wc.getURL() !== urlBefore || isStale?.()) {
    return { snapshot }
  }
  return applySnapshotDomFallback(snapshot, raw, options)
}

// Keep `--delta` revision baselines identical to agent-browser's internal tree so subsequent diffs never drift.
export function supportsDomFallback(
  snapshot: BrowserSnapshotResult['snapshot'],
  options: BrowserSnapshotOptions = {}
): boolean {
  if (options.delta) {
    return false
  }
  return typeof snapshot === 'string' || snapshot.kind === 'full'
}

export function parseProbeResult(raw: unknown): SnapshotDomFallbackProbeResult | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.items)) {
    return null
  }
  const items: SnapshotDomFallbackItem[] = []
  for (const entry of raw.items) {
    if (!isPlainRecord(entry) || typeof entry.selector !== 'string') {
      continue
    }
    const kind = entry.kind === 'anchor' || entry.kind === 'container' ? entry.kind : undefined
    items.push({
      label: typeof entry.label === 'string' ? entry.label : '',
      selector: entry.selector,
      kind
    })
  }
  const overflowCount =
    typeof raw.overflowCount === 'number' &&
    Number.isFinite(raw.overflowCount) &&
    raw.overflowCount > 0
      ? Math.floor(raw.overflowCount)
      : 0
  return { items, overflowCount }
}

function stripControlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    out += code <= 0x1f || code === 0x7f ? ' ' : value[i]
  }
  return out
}

function sanitizeLabel(label: string): string {
  const collapsed = stripControlChars(label).replace(/\s+/g, ' ').trim()
  return ellipsizeCodeUnits(collapsed, MAX_LABEL_CHARS)
}

export function isSafeSuggestedSelector(selector: string): boolean {
  if (!selector || selector.startsWith('--') || selector.length > MAX_SELECTOR_CHARS) {
    return false
  }
  const segments = selector.split(' > ')
  if (segments.length === 0 || segments.length > MAX_SELECTOR_SEGMENTS) {
    return false
  }
  return segments.every((segment) => SAFE_SELECTOR_SEGMENT.test(segment))
}

function sanitizeSelector(selector: string): string | null {
  const cleaned = stripControlChars(selector).trim()
  return isSafeSuggestedSelector(cleaned) ? cleaned : null
}

function escapeSnapshotQuotes(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

// agent-browser marks LI/TR containers clickable [cursor:pointer, onclick], focusable [tabindex], with an optional hint.
const NAMED_CLICKABLE_CONTAINER_REF =
  /^\s*- (?:listitem|row|LayoutTableRow) "((?:[^"\\]|\\.)+)" \[[^\]]*\bref=e\d+\b[^\]]*\](?: hint="(?:[^"\\]|\\.)*")? (?:clickable|focusable) \[[^\]]*\]/

function countNamedClickableContainerRefs(snapshot: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const line of snapshot.split('\n')) {
    const match = NAMED_CLICKABLE_CONTAINER_REF.exec(line)
    if (!match) {
      continue
    }
    const label = match[1].replace(/\\(["\\])/g, '$1')
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return counts
}
