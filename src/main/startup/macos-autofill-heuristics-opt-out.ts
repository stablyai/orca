import { systemPreferences } from 'electron'

// Opt out of macOS AppKit AutoFill heuristics to avoid permanent main-thread freezes on macOS 27 (#49007).
export function optOutOfMacosAutoFillHeuristics(): void {
  if (process.platform !== 'darwin' || typeof systemPreferences?.registerDefaults !== 'function') {
    return
  }
  try {
    systemPreferences.registerDefaults({
      NSAutoFillHeuristicControllerEnabled: false,
      NSAutoFillHeuristicsEnabled: false
    })
  } catch {
    // Ignore when Electron defaults cannot be registered in tests or headless contexts.
  }
}
