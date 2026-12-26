/** Upstream code kept in its own style, so merges stay small. Orca's rules skip it. */
export const VENDORED_SOURCE_PREFIXES = [
  'src/packages/xterm/src/',
  'src/packages/xterm/addons/',
  'src/packages/xterm/typings/',
  'mobile/packages/a2ui-react-native/'
]

export function isVendoredSource(file) {
  const normalized = file.replaceAll('\\', '/')
  return VENDORED_SOURCE_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}
