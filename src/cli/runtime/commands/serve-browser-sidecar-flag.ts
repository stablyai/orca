import {
  parseOrcadBrowserSidecarMode,
  resolveOrcadBrowserSidecarMode,
  type OrcadBrowserSidecarMode
} from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import { RuntimeClientError } from '../connection/types'

/**
 * Parse and validate --no-browser / --browser-sidecar CLI flags, and fail closed on invalid
 * ORCA_BROWSER_SIDECAR env values when no CLI flag overrides it. Returns null when omitted on CLI.
 */
export function getOptionalServeBrowserSidecar(
  flags: Map<string, string | boolean>,
  env: NodeJS.ProcessEnv = process.env
): OrcadBrowserSidecarMode | null {
  const noBrowser = flags.get('no-browser') === true
  const hasSidecarFlag = flags.has('browser-sidecar')
  if (noBrowser && hasSidecarFlag) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --no-browser or --browser-sidecar, not both.'
    )
  }
  if (hasSidecarFlag) {
    const raw = flags.get('browser-sidecar')
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Missing value for --browser-sidecar. Expected one of: on-demand, eager, off.'
      )
    }
    try {
      return parseOrcadBrowserSidecarMode(raw, '--browser-sidecar')
    } catch (error) {
      throw new RuntimeClientError(
        'invalid_argument',
        error instanceof Error ? error.message : `Invalid --browser-sidecar value: ${raw}`
      )
    }
  }
  if (noBrowser) {
    return 'off'
  }
  try {
    // Validate ORCA_BROWSER_SIDECAR early so typos fail closed before launching serve/supervise.
    resolveOrcadBrowserSidecarMode({ env })
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : 'Invalid ORCA_BROWSER_SIDECAR value.'
    )
  }
  return null
}
