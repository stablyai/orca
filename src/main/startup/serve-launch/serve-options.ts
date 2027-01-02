import {
  getServeFlagTypoError,
  getServeOptionValidationError
} from '#shared/remote-runtime/serve-supervisor/serve-option-validation'
import {
  parseOrcadBrowserSidecarMode,
  type OrcadBrowserSidecarMode
} from '#shared/remote-runtime/serve-supervisor/orcad-browser-sidecar-config'
import { resolveOrcadBindHost } from '#shared/remote-runtime/orcad-lifecycle/orcad-bind-address'
import { isCliSwitchValueOn } from '#shared/cli/cli-argument-boundary'

export type ServeOptions = {
  json: boolean
  wsPort?: number
  bind?: string
  pairingAddress: string | null
  noPairing: boolean
  mobilePairing: boolean
  grantDesktopControl: boolean
  allowPublic: boolean
  refusePublic: boolean
  browserSidecar?: OrcadBrowserSidecarMode
  recipeJson: boolean
  projectRoot: string | null
}

function optionsBeforeTerminator(argv: readonly string[]): readonly string[] {
  const terminatorIndex = argv.indexOf('--')
  return terminatorIndex === -1 ? argv : argv.slice(0, terminatorIndex)
}

function optionName(token: string): string {
  const equalsIndex = token.indexOf('=')
  return equalsIndex === -1 ? token : token.slice(0, equalsIndex)
}

function lastValueOccurrence(
  argv: readonly string[],
  flags: readonly string[]
): string | null | undefined {
  const flagNames = new Set(flags)
  let value: string | null | undefined
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    const name = optionName(token)
    if (!flagNames.has(name)) {
      continue
    }

    const equalsIndex = token.indexOf('=')
    if (equalsIndex !== -1) {
      const assigned = token.slice(equalsIndex + 1)
      value = assigned || null
      continue
    }

    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      value = next || null
      index += 1
    } else {
      value = null
    }
  }
  return value
}

function valueAfter(
  argv: readonly string[],
  flags: readonly string[],
  required: boolean,
  displayFlag: string
): string | null {
  const value = lastValueOccurrence(argv, flags)
  if (value === undefined || value === null) {
    if (required && value !== undefined) {
      throw new Error(`Missing value for ${displayFlag}.`)
    }
    return null
  }
  return value
}

function lastBooleanValue(
  argv: readonly string[],
  flags: readonly string[],
  // CLI boolean flags are true only in bare form; `--flag=...` is a string value.
  isAssignedValueOn: (value: string) => boolean = () => false
): boolean {
  const flagNames = new Set(flags)
  let value = false
  for (const token of argv) {
    const name = optionName(token)
    if (!flagNames.has(name)) {
      continue
    }
    value = name === token || isAssignedValueOn(token.slice(name.length + 1))
  }
  return value
}

/** Parse and validate the serve options shared by direct CLI and Electron startup paths. */
export function getServeOptions(argv: readonly string[]): ServeOptions {
  const optionsArgv = optionsBeforeTerminator(argv)
  const typoError = getServeFlagTypoError(optionsArgv)
  if (typoError) {
    throw new Error(typoError)
  }

  const rawPort = valueAfter(optionsArgv, ['--serve-port', '--port'], true, '--serve-port')
  let wsPort: number | undefined
  if (rawPort) {
    const parsedPort = rawPort.trim().length > 0 ? Number(rawPort) : Number.NaN
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
      throw new Error(`Invalid --serve-port value: ${rawPort}`)
    }
    wsPort = parsedPort
  }

  const rawBind = valueAfter(optionsArgv, ['--serve-bind', '--bind'], true, '--serve-bind')
  const bind = rawBind === null ? undefined : resolveOrcadBindHost(rawBind)
  const noBrowser = lastBooleanValue(optionsArgv, ['--serve-no-browser', '--no-browser'])
  const rawBrowserSidecar = valueAfter(
    optionsArgv,
    ['--serve-browser-sidecar', '--browser-sidecar'],
    true,
    '--serve-browser-sidecar'
  )

  const options: ServeOptions = {
    // Read like the CLI's global switches, so `--json=false` is off.
    json: lastBooleanValue(optionsArgv, ['--serve-json', '--json'], isCliSwitchValueOn),
    ...(wsPort !== undefined ? { wsPort } : {}),
    ...(bind !== undefined ? { bind } : {}),
    pairingAddress: valueAfter(
      optionsArgv,
      ['--serve-pairing-address', '--pairing-address'],
      false,
      '--serve-pairing-address'
    ),
    noPairing: lastBooleanValue(optionsArgv, ['--serve-no-pairing', '--no-pairing']),
    mobilePairing: lastBooleanValue(optionsArgv, ['--serve-mobile-pairing', '--mobile-pairing']),
    grantDesktopControl: lastBooleanValue(optionsArgv, [
      '--serve-grant-desktop-control',
      '--grant-desktop-control'
    ]),
    allowPublic: lastBooleanValue(optionsArgv, ['--serve-allow-public', '--allow-public']),
    refusePublic: lastBooleanValue(optionsArgv, ['--serve-refuse-public', '--refuse-public']),
    recipeJson: lastBooleanValue(optionsArgv, ['--serve-recipe-json', '--recipe-json']),
    projectRoot: valueAfter(
      optionsArgv,
      ['--serve-project-root', '--project-root'],
      false,
      '--serve-project-root'
    )
  }
  const validationError = getServeOptionValidationError({
    ...options,
    noBrowser,
    browserSidecar: rawBrowserSidecar
  })
  if (validationError) {
    throw new Error(validationError)
  }
  if (noBrowser) {
    options.browserSidecar = 'off'
  } else if (rawBrowserSidecar !== null) {
    options.browserSidecar = parseOrcadBrowserSidecarMode(
      rawBrowserSidecar,
      '--serve-browser-sidecar'
    )
  }
  return options
}
