// Remember repeatable deployment refusals per app version; host-fixable settings must be reprobed.
import {
  parseIncompatibleArchitecture,
  parseMissingSharedLibrary,
  parseNodeAbiMismatch,
  parseUnmetCxxVersion,
  parseUnmetGlibcVersion
} from '../native-runtime/native-host-abi'

export class OrcadHostUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OrcadHostUnsupportedError'
  }
}

export class OrcadArtifactsUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OrcadArtifactsUnavailableError'
  }
}

export class OrcadStdioBridgeUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OrcadStdioBridgeUnavailableError'
  }
}

export const ORCAD_TUNNEL_UNAVAILABLE_REASON = 'ssh_tunnel_unavailable'
export const ORCAD_WINDOWS_LAUNCH_REFUSED_CODE = 'orcad_windows_launch_refused'
export const ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE = 'orcad_windows_command_line_unsafe'

export type OrcadHostUnavailableReason =
  | 'unsupported_host'
  | 'artifacts_unavailable'
  | 'libc_unidentified'
  | 'runtime_self_test'
  | 'runtime_missing_library'
  | 'runtime_noexec'
  | 'windows_build_unsupported'
  | 'windows_no_extractor'
  | 'security_software'
  | 'native_preflight'
  | typeof ORCAD_TUNNEL_UNAVAILABLE_REASON

const UNAVAILABLE_BY_ERROR_NAME: Record<string, OrcadHostUnavailableReason> = {
  OrcadHostUnsupportedError: 'unsupported_host',
  OrcadArtifactsUnavailableError: 'artifacts_unavailable',
  OrcadRemoteLaunchUnsupportedError: 'unsupported_host',
  UnidentifiedHostLibcError: 'libc_unidentified',
  RemoteNodeRuntimeSelfTestError: 'runtime_self_test',
  RemoteNodeRuntimeMissingLibraryError: 'runtime_missing_library',
  RemoteNodeRuntimeNoexecError: 'runtime_noexec',
  RemoteWindowsBuildUnsupportedError: 'windows_build_unsupported',
  RemoteNodeRuntimeNoExtractorError: 'windows_no_extractor',
  RemoteNodeRuntimeSecurityModifiedError: 'security_software',
  OrcadStdioBridgeUnavailableError: ORCAD_TUNNEL_UNAVAILABLE_REASON,
  OrcadWindowsLaunchRefusedError: 'unsupported_host',
  OrcadWindowsCommandLineError: 'unsupported_host'
}

// Permanent Windows refusals repeat; preflight failures only repeat on loader/ABI incompatibility.
const UNAVAILABLE_BY_DEFERRAL_CODE: Record<string, OrcadHostUnavailableReason> = {
  [ORCAD_WINDOWS_LAUNCH_REFUSED_CODE]: 'unsupported_host',
  [ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE]: 'unsupported_host'
}

const MUSL_MISSING_SYMBOL = /Error relocating [^\r\n]+: [^\r\n]+: symbol not found/

function classifyPreflightUnavailableReason(reason: string): OrcadHostUnavailableReason | null {
  if (!reason) {
    return null
  }
  if (
    parseUnmetGlibcVersion(reason) ||
    parseUnmetCxxVersion(reason) ||
    parseNodeAbiMismatch(reason) ||
    MUSL_MISSING_SYMBOL.test(reason)
  ) {
    return 'native_preflight'
  }
  if (parseIncompatibleArchitecture(reason)) {
    return 'unsupported_host'
  }
  if (parseMissingSharedLibrary(reason)) {
    return 'runtime_missing_library'
  }
  return null
}

// Reprobed on every connect, so fixing or upgrading the host needs no new Orca version.
const FIXABLE_ON_HOST: ReadonlySet<string> = new Set<OrcadHostUnavailableReason>([
  'runtime_missing_library',
  'runtime_noexec',
  'windows_build_unsupported',
  'windows_no_extractor'
])

export function isOrcadHostUnavailableFixableOnHost(reason: string): boolean {
  return FIXABLE_ON_HOST.has(reason)
}

export function orcadCandidateLaunchFailureCode(error: unknown): string {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === ORCAD_WINDOWS_LAUNCH_REFUSED_CODE ||
    code === ORCAD_WINDOWS_COMMAND_LINE_UNSAFE_CODE
    ? code
    : 'orcad_candidate_launch_failed'
}

export function classifyOrcadHostUnavailable(failure: unknown): OrcadHostUnavailableReason | null {
  if (failure instanceof Error) {
    return UNAVAILABLE_BY_ERROR_NAME[failure.name] ?? null
  }
  if (failure && typeof failure === 'object' && 'code' in failure) {
    const code = failure.code
    if (typeof code !== 'string') {
      return null
    }
    if (code === 'orcad_candidate_preflight_failed') {
      const reason = 'reason' in failure && typeof failure.reason === 'string' ? failure.reason : ''
      return classifyPreflightUnavailableReason(reason)
    }
    return UNAVAILABLE_BY_DEFERRAL_CODE[code] ?? null
  }
  return null
}
