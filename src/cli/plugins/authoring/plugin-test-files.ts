/** Plugin test files `orca plugin test` runs. */
export const PLUGIN_TEST_FILE = /\.test\.(?:tsx?|mts|jsx?|mjs)$/i
// Not plugin sources: dependencies, Orca's own generated files, VCS and build output.
const SKIPPED_DIRS = new Set(['node_modules', '.orca', '.git', 'dist', 'out', 'coverage'])

export function isPluginTestDirectory(name: string): boolean {
  return !SKIPPED_DIRS.has(name) && !name.startsWith('.')
}
