import {
  ORCA_BROWSER_SIDECAR_ENV,
  parseOrcadBrowserSidecarMode,
  type OrcadBrowserSidecarMode
} from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import { RuntimeClientError } from '../connection/types'

/**
 * Parse and validate --no-browser / --browser-sidecar CLI flags, and fail closed on invalid
 * ORCA_BROWSER_SIDECAR env values when no CLI flag overrides it. When `includeEnv` is true
 * (used by `serve service install`), a valid env-selected mode is returned so it is written to the unit.
 */
export function getOptionalServeBrowserSidecar(
  flags: Map<string, string | boolean>,
  env: NodeJS.ProcessEnv = process.env,
  options: { includeEnv?: boolean } = {}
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
  const rawEnv = env[ORCA_BROWSER_SIDECAR_ENV]
  if (rawEnv === undefined || rawEnv.trim().length === 0) {
    return null
  }
  try {
    // Validate ORCA_BROWSER_SIDECAR early so typos fail closed before launching or installing serve.
    const envMode = parseOrcadBrowserSidecarMode(rawEnv, ORCA_BROWSER_SIDECAR_ENV)
    return options.includeEnv ? envMode : null
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : 'Invalid ORCA_BROWSER_SIDECAR value.'
    )
  }
}
