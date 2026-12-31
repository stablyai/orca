import type { OrcadOptions } from './orcad-start-contract'
import { getServeOptionValidationError } from '../../../shared/remote-runtime/serve-supervisor/serve-option-validation'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { WEB_CLIENT_INDEX_FILENAME } from '../../../shared/web-client/bundled-web-client-root'
export { ORCAD_USAGE } from './orcad-usage'

type OrcadCommandArguments = OrcadOptions & { help?: boolean; version?: boolean }

/** Value-taking flags consume the next token even if it resembles another flag. */
export function parseArgs(argv: string[]): OrcadCommandArguments {
  const options: OrcadCommandArguments = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      options.help = true
    } else if (arg === '--version' || arg === '-v') {
      options.version = true
    } else if (arg === '--port') {
      const raw = argv[i + 1]
      const port = raw !== undefined && raw.trim().length > 0 ? Number(raw) : Number.NaN
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`--port expects an integer 0-65535, got ${raw ?? "''"}`)
      }
      options.port = port
      i += 1
    } else if (arg === '--json') {
      options.json = true
    } else if (arg === '--allow-public') {
      options.allowPublic = true
    } else if (arg === '--refuse-public') {
      options.refusePublic = true
    } else if (arg === '--no-pairing') {
      options.noPairing = true
    } else if (arg === '--mobile-pairing') {
      options.mobilePairing = true
    } else if (arg === '--grant-desktop-control') {
      options.grantDesktopControl = true
    } else if (arg === '--recipe-json') {
      options.recipeJson = true
    } else if (arg === '--project-root') {
      const value = argv[i + 1]
      if (!value) {
        throw new Error('--project-root expects a value')
      }
      options.projectRoot = value
      i += 1
    } else if (arg === '--bind') {
      const value = argv[i + 1]
      if (value === undefined) {
        throw new Error('--bind expects a value')
      }
      options.bind = value
      i += 1
    } else if (arg === '--web-client-root') {
      const value = argv[i + 1]
      if (!value) {
        throw new Error('--web-client-root expects a value')
      }
      options.webClientRoot = value
      i += 1
    } else if (arg === '--pairing-address') {
      const value = argv[i + 1]
      if (!value) {
        throw new Error('--pairing-address expects a value')
      }
      options.pairingAddress = value
      i += 1
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  const validationError = getServeOptionValidationError({
    bind: options.bind,
    noPairing: options.noPairing === true,
    mobilePairing: options.mobilePairing === true,
    grantDesktopControl: options.grantDesktopControl,
    allowPublic: options.allowPublic,
    refusePublic: options.refusePublic,
    recipeJson: options.recipeJson === true,
    projectRoot: options.projectRoot
  })
  if (validationError) {
    throw new Error(validationError)
  }
  return options
}

/** Reject web roots without an index before pairing can advertise a broken URL. */
export function resolveOrcadWebClientRoot(
  requested: string | undefined,
  warn: (message: string) => void = console.warn
): string | undefined {
  if (!requested) {
    return undefined
  }
  const root = resolve(requested)
  if (!existsSync(join(root, WEB_CLIENT_INDEX_FILENAME))) {
    warn(`[orcad] no ${WEB_CLIENT_INDEX_FILENAME} in ${root}; serving without the browser client`)
    return undefined
  }
  return root
}
