import { access } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { expandWindowsEnvironmentVariables } from '../../../shared/shell/launch/windows-environment-expansion'
import { decodeRegExeOutput } from '../../windows/reg-exe-output-decoding'
import type { LaunchableInstalledBrowser } from './launchable-installed-browser'

const START_MENU_INTERNET = 'SOFTWARE\\Clients\\StartMenuInternet'
// HKCU first: a per-user registration overrides the machine-wide one with the same key name.
const REGISTRY_ROOTS = [
  `HKCU\\${START_MENU_INTERNET}`,
  `HKLM\\${START_MENU_INTERNET}`,
  `HKLM\\SOFTWARE\\WOW6432Node\\Clients\\StartMenuInternet`
]
const ROOT_LONG_NAMES: Record<string, string> = {
  HKCU: 'HKEY_CURRENT_USER',
  HKLM: 'HKEY_LOCAL_MACHINE'
}
const REG_QUERY_TIMEOUT_MS = 5_000

export type WindowsBrowserRegistration = { keyName: string; name: string; command: string }

function longRegistryPath(path: string): string {
  const [root, ...rest] = path.split('\\')
  return [ROOT_LONG_NAMES[root] ?? root, ...rest].join('\\').toLowerCase()
}

/** Parses `reg query <StartMenuInternet> /s /ve`, whose default-value label is localized. */
export function parseStartMenuInternetDefaults(
  output: string,
  queriedRoot: string
): WindowsBrowserRegistration[] {
  const rootPrefix = `${longRegistryPath(queriedRoot)}\\`
  const names = new Map<string, string>()
  const commands = new Map<string, string>()
  let currentKey: string | null = null
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) {
      currentKey = line.trim()
      continue
    }
    const value = /^\s+\S.*?\s{2,}REG_(?:EXPAND_)?SZ\s{2,}(.*)$/.exec(line)?.[1]?.trim()
    if (!currentKey || !value || !currentKey.toLowerCase().startsWith(rootPrefix)) {
      continue
    }
    const relative = currentKey.slice(rootPrefix.length).split('\\')
    const keyName = relative[0]
    if (relative.length === 1) {
      names.set(keyName, value)
    } else if (relative.slice(1).join('\\').toLowerCase() === 'shell\\open\\command') {
      commands.set(keyName, value)
    }
  }
  const registrations: WindowsBrowserRegistration[] = []
  for (const [keyName, command] of commands) {
    const name = names.get(keyName)
    // reg.exe prints an unset default as a localized "(value not set)".
    const usableName = name && !/^\(.*\)$/.test(name) ? name : keyName
    registrations.push({ keyName, name: usableName, command })
  }
  return registrations
}

/** The program a `shell\open\command` value runs; its trailing arguments are not reused. */
export function windowsCommandExecutable(command: string, env: NodeJS.ProcessEnv): string | null {
  const expanded = expandWindowsEnvironmentVariables(command.trim(), env)
  if (expanded.startsWith('"')) {
    const end = expanded.indexOf('"', 1)
    return end > 1 ? expanded.slice(1, end) : null
  }
  const exe = /^(.*?\.exe)(?:\s|$)/i.exec(expanded)?.[1]
  return exe ?? null
}

async function queryRegistryRoot(root: string): Promise<WindowsBrowserRegistration[]> {
  const result = await runProcess({
    program: windowsSystem32Binary('reg.exe'),
    args: ['query', root, '/s', '/ve'],
    timeoutMs: REG_QUERY_TIMEOUT_MS,
    captureStdoutAsBytes: true
  })
  if (result.code !== 0) {
    return []
  }
  return parseStartMenuInternetDefaults(
    await decodeRegExeOutput(result.stdoutBytes ?? Buffer.alloc(0)),
    root
  )
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function detectWindowsInstalledBrowsers(): Promise<LaunchableInstalledBrowser[]> {
  const perRoot = await Promise.all(REGISTRY_ROOTS.map((root) => queryRegistryRoot(root)))
  const seen = new Set<string>()
  const browsers: LaunchableInstalledBrowser[] = []
  for (const registration of perRoot.flat()) {
    const key = registration.keyName.toLowerCase()
    if (seen.has(key)) {
      continue
    }
    const program = windowsCommandExecutable(registration.command, process.env)
    if (!program || !(await exists(program))) {
      continue
    }
    seen.add(key)
    browsers.push({
      id: `windows:${registration.keyName}`,
      name: registration.name,
      program,
      argsFor: (url) => [url]
    })
  }
  return browsers
}
