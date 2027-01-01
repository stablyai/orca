import { translate } from '@/i18n/i18n'

const KNOWN_CLI_DETAILS: {
  test: RegExp | string
  key: string
  fallback: string
  vars?: (match: RegExpMatchArray | null, raw: string) => Record<string, string | number>
}[] = [
  {
    test: 'Development mode uses a generated launcher for validation only.',
    key: 'auto.lib.cli.detail.devLauncherOnly',
    fallback: 'Development mode uses a generated launcher for validation only.'
  },
  {
    test: 'The bundled CLI launcher is missing from this Orca build.',
    key: 'auto.lib.cli.detail.launcherMissing',
    fallback: 'The bundled CLI launcher is missing from this Orca build.'
  },
  {
    test: 'Orca is running from a temporary folder left by a failed update. Reinstall Orca to use the CLI in other terminals.',
    key: 'auto.lib.cli.detail.failedUpdateCopy',
    fallback:
      'Orca is running from a temporary folder left by a failed update. Reinstall Orca to use the CLI in other terminals.'
  },
  {
    test: 'CLI registration is not implemented on this platform.',
    key: 'auto.lib.cli.detail.platformUnsupported',
    fallback: 'CLI registration is not implemented on this platform.'
  },
  {
    test: 'CLI registration is unavailable on this build.',
    key: 'auto.lib.cli.detail.registrationUnavailable',
    fallback: 'CLI registration is unavailable on this build.'
  },
  {
    test: 'CLI registration is managed on the Orca server, not in the web browser.',
    key: 'auto.web.preloadApi.cliManagedOnServer',
    fallback: 'CLI registration is managed on the Orca server, not in the web browser.'
  },
  {
    test: 'WSL CLI registration is unavailable.',
    key: 'auto.lib.cli.detail.wslRegistrationUnavailable',
    fallback: 'WSL CLI registration is unavailable.'
  },
  {
    test: 'WSL CLI registration is only available on Windows.',
    key: 'auto.lib.cli.detail.wslWindowsOnly',
    fallback: 'WSL CLI registration is only available on Windows.'
  },
  {
    test: 'No WSL distribution is available.',
    key: 'auto.lib.cli.detail.noWslDistro',
    fallback: 'No WSL distribution is available.'
  },
  {
    test: 'The Windows Orca CLI launcher is missing.',
    key: 'auto.lib.cli.detail.windowsLauncherMissing',
    fallback: 'The Windows Orca CLI launcher is missing.'
  },
  {
    test: 'Unable to resolve the WSL home directory.',
    key: 'auto.lib.cli.detail.wslHomeUnresolved',
    fallback: 'Unable to resolve the WSL home directory.'
  },
  {
    test: 'Could not reach the WSL distro. Try again.',
    key: 'auto.lib.cli.detail.wslDistroUnreachable',
    fallback: 'Could not reach the WSL distro. Try again.'
  },
  {
    test: 'WSL Windows interop is unavailable; Orca cannot launch the Windows CLI from WSL.',
    key: 'auto.lib.cli.detail.wslInteropUnavailable',
    fallback: 'WSL Windows interop is unavailable; Orca cannot launch the Windows CLI from WSL.'
  },
  {
    test: 'The Orca launcher exists, but Orca could not check your Windows user PATH.',
    key: 'auto.lib.cli.detail.windowsPathCheckFailed',
    fallback: 'The Orca launcher exists, but Orca could not check your Windows user PATH.'
  },
  {
    test: /WSL command timed out after (\d+)ms\.?/i,
    key: 'auto.lib.cli.detail.wslCommandTimedOut',
    fallback: 'WSL command timed out after {{ms}}ms.',
    vars: (match) => ({ ms: match?.[1] ?? '10000' })
  },
  {
    test: /Windows PATH command timed out after (\d+)ms\.?/i,
    key: 'auto.lib.cli.detail.windowsPathTimedOut',
    fallback: 'Windows PATH command timed out after {{ms}}ms.',
    vars: (match) => ({ ms: match?.[1] ?? '10000' })
  },
  {
    test: /^EACCES:\s*permission denied,\s*readlink\s+['"](.+)['"]$/i,
    key: 'auto.lib.cli.detail.readlinkPermissionDenied',
    fallback:
      'Orca does not have permission to inspect {{path}}. Check the path and its parent directory permissions, then try again.',
    vars: (match) => ({ path: match?.[1] ?? 'orca' })
  },
  {
    test: /^(.+) belongs to another Orca app \((.+)\)\. Register replaces it\. To switch back, register the CLI again in that app\.?$/,
    key: 'auto.lib.cli.detail.otherAppOwnsLink',
    fallback:
      '{{path}} belongs to another Orca app ({{app}}). Register replaces it. To switch back, register the CLI again in that app.',
    vars: (match) => ({ path: match?.[1] ?? '', app: match?.[2] ?? '' })
  },
  {
    test: /^Replaced the (.+) link to (.+)\. To switch back, register the CLI again in that app\.?$/,
    key: 'auto.lib.cli.detail.replacedOtherAppLink',
    fallback:
      'Replaced the {{path}} link to {{app}}. To switch back, register the CLI again in that app.',
    vars: (match) => ({ path: match?.[1] ?? '', app: match?.[2] ?? '' })
  },
  {
    test: /Registered at (.+)\.?$/,
    key: 'auto.lib.cli.detail.registeredAt',
    fallback: 'Registered at {{path}}.',
    vars: (match) => ({ path: (match?.[1] ?? '').replace(/\.$/, '') })
  },
  {
    test: /Registered in (.+) at (.+)\.?$/,
    key: 'auto.lib.cli.detail.registeredInDistroAt',
    fallback: 'Registered in {{distro}} at {{path}}.',
    vars: (match) => ({
      distro: match?.[1] ?? '',
      path: (match?.[2] ?? '').replace(/\.$/, '')
    })
  },
  {
    test: /(.+) exists but is not an Orca launcher script\.?$/,
    key: 'auto.lib.cli.detail.notOrcaLauncherScript',
    fallback: '{{path}} exists but is not an Orca launcher script.',
    vars: (match) => ({ path: match?.[1] ?? '' })
  },
  {
    test: /(.+) exists but is not an Orca symlink\.?$/,
    key: 'auto.lib.cli.detail.notOrcaSymlink',
    fallback: '{{path}} exists but is not an Orca symlink.',
    vars: (match) => ({ path: match?.[1] ?? '' })
  },
  {
    test: /(.+) points to a different launcher\.?$/,
    key: 'auto.lib.cli.detail.differentLauncher',
    fallback: '{{path}} points to a different launcher.',
    vars: (match) => ({ path: match?.[1] ?? '' })
  },
  {
    test: /(.+) contains an older Orca launcher\.?$/,
    key: 'auto.lib.cli.detail.olderLauncher',
    fallback: '{{path}} contains an older Orca launcher.',
    vars: (match) => ({ path: match?.[1] ?? '' })
  },
  {
    test: /^(.+) cannot be read\. Register again to repair it\.?$/i,
    key: 'auto.lib.cli.detail.unreadableSymlink',
    fallback: '{{path}} cannot be read. Register again to repair it.',
    vars: (match) => ({ path: match?.[1] ?? 'orca' })
  },
  {
    test: /^(.+) does not point to the current Orca AppImage payload\.?$/,
    key: 'auto.lib.cli.detail.appImagePayloadStale',
    fallback: '{{commandPath}} does not point to the current Orca AppImage payload.',
    vars: (match) => ({ commandPath: match?.[1] ?? 'orca' })
  },
  {
    test: /^(.+) is no longer an installed WSL distro, so nothing is registered in it\.?$/,
    key: 'auto.lib.cli.detail.wslDistroRemoved',
    fallback: '{{distro}} is no longer an installed WSL distro, so nothing is registered in it.',
    vars: (match) => ({ distro: match?.[1] ?? '' })
  },
  {
    test: /^WSL \((.+)\) did not respond in time\. It may still be starting; refresh to try again\.?$/,
    key: 'auto.lib.cli.detail.wslNotResponding',
    fallback:
      'WSL ({{distro}}) did not respond in time. It may still be starting; refresh to try again.',
    vars: (match) => ({ distro: match?.[1] ?? '' })
  },
  {
    test: /^WSL \((.+)\) did not respond in time\. It may still be starting; try again\.?$/,
    key: 'auto.lib.cli.detail.wslNotRespondingRetry',
    fallback: 'WSL ({{distro}}) did not respond in time. It may still be starting; try again.',
    vars: (match) => ({ distro: match?.[1] ?? '' })
  }
]

function stripElectronInvokePrefix(raw: string): string {
  const match = raw.match(/Error invoking remote method '[^']+': [A-Za-z_$][\w$]*:\s*(.+)$/s)
  return match?.[1]?.trim() || raw
}

/** Path may be blank when status is still resolving — keep a usable command token. */
function registerPathToken(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : 'orca'
}

/** Map stable English "Register … to use Orca from …" status details. */
function formatRegisterCliDetail(normalized: string): string | null {
  const wsl = normalized.match(/^Register\s*(.*?)\s+to use Orca from WSL\.?$/i)
  if (wsl) {
    return translate(
      'auto.lib.cli.detail.registerForWsl',
      'Register {{path}} to use Orca from WSL.',
      { path: registerPathToken(wsl[1]) }
    )
  }
  const terminal = normalized.match(/^Register\s*(.*?)\s+to use Orca from the terminal\.?$/i)
  if (terminal) {
    return translate(
      'auto.lib.cli.detail.registerForTerminal',
      'Register {{path}} to use Orca from the terminal.',
      { path: registerPathToken(terminal[1]) }
    )
  }
  const windowsShell = normalized.match(
    /^Register\s*(.*?)\s+to use Orca from Command Prompt or PowerShell\.?$/i
  )
  if (windowsShell) {
    return translate(
      'auto.lib.cli.detail.registerForWindowsShell',
      'Register {{path}} to use Orca from Command Prompt or PowerShell.',
      { path: registerPathToken(windowsShell[1]) }
    )
  }
  return null
}

export function formatCliUserFacingDetail(raw: string | null | undefined): string {
  if (!raw?.trim()) {
    return ''
  }
  const normalized = stripElectronInvokePrefix(raw.trim())
  const registerCopy = formatRegisterCliDetail(normalized)
  if (registerCopy) {
    return registerCopy
  }
  for (const known of KNOWN_CLI_DETAILS) {
    if (typeof known.test === 'string') {
      if (normalized === known.test || normalized.includes(known.test)) {
        return translate(known.key, known.fallback)
      }
      continue
    }
    const match = normalized.match(known.test)
    if (match) {
      return translate(known.key, known.fallback, known.vars?.(match, normalized))
    }
  }
  return normalized
}
