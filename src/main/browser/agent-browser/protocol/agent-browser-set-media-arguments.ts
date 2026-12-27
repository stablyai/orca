import type { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import { BrowserError } from '../../browser-error'

// Why: agent-browser's `set media` matches the bare tokens dark/light/reduced-motion
// anywhere in its args and silently ignores everything else, so map Orca's values here.
export function agentBrowserSetMediaArguments(colorScheme: unknown, reducedMotion: unknown) {
  const args = ['set', 'media']
  // The legacy command sets no-preference when the reduced-motion token is absent.
  const override: BrowserPageEmulation = {
    kind: 'media',
    forcedColors: 'reset',
    reducedMotion: 'no-preference'
  }
  if (colorScheme === 'dark' || colorScheme === 'light') {
    args.push(colorScheme)
    override.colorScheme = colorScheme
  } else if (colorScheme != null) {
    throw new BrowserError(
      'invalid_argument',
      `Unsupported --color-scheme: ${String(colorScheme)} (expected dark or light)`
    )
  }
  if (reducedMotion === 'reduce') {
    args.push('reduced-motion')
    override.reducedMotion = reducedMotion
  } else if (reducedMotion != null && reducedMotion !== 'no-preference') {
    throw new BrowserError(
      'invalid_argument',
      `Unsupported --reduced-motion: ${String(reducedMotion)} (expected reduce or no-preference)`
    )
  }
  return { args, override }
}
