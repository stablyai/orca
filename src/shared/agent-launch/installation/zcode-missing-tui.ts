/** ZCode’s desktop runtime can pass version/doctor/headless probes without @zcode/tui, then fail interactive launch. Detect the missing package to avoid reporting working hook setup as usable TUI support.
 * Recorded evidence: src/main/runtime/__fixtures__/zcode-missing-tui.txt. */

// Wrappers word this differently from Node; only the bare package name is stable. Stack-trace paths through an installed @zcode/tui must not match.
const ZCODE_TUI_PACKAGE_RE = /(?<![\w/\\])@zcode\/tui(?![\w/\\-])/

/** Unknown means the probe could not determine support; callers must not classify that build as broken. */
export type ZCodeInteractiveCapability = 'interactive' | 'missing-tui' | 'unknown'

/** Healthy builds also exit non-zero without a TTY, so a failure alone never means the TUI is missing. */
export function classifyZCodeProbe(
  exitCode: number | null,
  output: string
): ZCodeInteractiveCapability {
  if (exitCode !== 0 && ZCODE_TUI_PACKAGE_RE.test(output)) {
    return 'missing-tui'
  }
  // The shell could not run ZCode at all, which proves nothing about its TUI.
  return exitCode === 126 || exitCode === 127 ? 'unknown' : 'interactive'
}
