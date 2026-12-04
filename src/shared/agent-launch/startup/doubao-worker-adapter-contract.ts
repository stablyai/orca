/** Product contract between the doubao worker adapter and Orca's carried-exit watcher.
 *
 *  The adapter (doubao-worker-adapter.mjs, shipped as a raw .mjs file so it cannot import TS)
 *  always writes a completion line to stderr when the launched CLI ends — its own real
 *  observation, never fixture-gated. Two independent facts make a pane-screen line acceptable
 *  end evidence, and BOTH are required; a screen line alone is never trusted as a process fact:
 *
 *  1. Per-launch nonce: the adapter generates a fresh 16-hex nonce per launch
 *     (`crypto.randomBytes(8)`), so the same task spec launched twice produces different lines.
 *     A marker left on a reused pane by a previous round therefore cannot be this round's
 *     evidence. The nonce is generated inside the adapter and never travels in the child's
 *     environment, so ordinary task output cannot contain it.
 *  2. Adapter-written receipt file: before printing the marker the adapter writes
 *     `<osTmp>/orca-doubao-adapter-exit/<nonce>.json` naming this terminal handle and the
 *     receipt time. Only the adapter process knows the nonce, so only it can write that file;
 *     the watcher accepts the marker only when the receipt exists, names THIS handle, and was
 *     written at or after this launch (`endedAt >= launchedAt`) — which also rejects a previous
 *     round's receipt on a reused pane.
 *
 *  Honest limits: this proves the end line came from an adapter exit callback of this launch,
 *  not merely that the text appeared on screen. A deliberately adversarial CLI that reads its
 *  parent process's memory could still forge the pair — that is outside the accidental-misread
 *  threat model this contract addresses. Without a verifiable receipt the watcher maintains
 *  `unknown` and records no exit fact (fail-closed). The adapter's literals MUST stay
 *  byte-identical to these constants; both sides are drift-guarded by
 *  wait-for-carried-launch.test.ts. */

/** The adapter's stderr line opens with this literal, then the nonce, then the detail. */
export const DOUBAO_ADAPTER_MARKER_OPEN = 'orca-doubao-adapter['

/** Exit detail: the CLI ended on its own with the code the adapter observed. */
export const DOUBAO_ADAPTER_EXIT_DETAIL = ']: cli exited (code '

/** Signal detail: the CLI was terminated by the named signal. */
export const DOUBAO_ADAPTER_SIGNAL_DETAIL = ']: cli terminated by signal '

/** Nonce shape the adapter emits: 16 lowercase hex characters (8 random bytes). */
export const DOUBAO_ADAPTER_NONCE_PATTERN = '[0-9a-f]{16}'

/** Full end-line shape, matched against one pane-screen line at a time. The shared literals are
 *  human-readable contract text, so they are regex-escaped when composed into the pattern. */
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const DOUBAO_ADAPTER_END_LINE_SOURCE =
  `${escapeRegExp(DOUBAO_ADAPTER_MARKER_OPEN)}(${DOUBAO_ADAPTER_NONCE_PATTERN})` +
  `(?:${escapeRegExp(DOUBAO_ADAPTER_EXIT_DETAIL)}\\d+\\)|${escapeRegExp(DOUBAO_ADAPTER_SIGNAL_DETAIL)}\\w+)`

/** Extract the per-launch nonce from a marker-shaped pane-screen line, or null when the line is
 *  not a complete marker (an old nonce-less marker, an echo of task text, or any other line). */
export function doubaoAdapterEndLineNonce(line: string): string | null {
  const match = new RegExp(DOUBAO_ADAPTER_END_LINE_SOURCE).exec(line)
  return match ? (match[1] ?? null) : null
}

/** Whether a pane-screen line is a complete end marker carrying THIS nonce (the nonce the
 *  watcher verified against the adapter's receipt file). */
export function isDoubaoAdapterEndLine(line: string, expectedNonce: string): boolean {
  return doubaoAdapterEndLineNonce(line) === expectedNonce
}
