/** Warnings for custom-agent `--focus` requests that could not switch an Orca window to the new tab. */

import { quotePosixDoubleQuotedUnlessPlain } from '../shell/launch/shell-argument-quoting'

export function formatEnvironmentSwitchFlag(environmentId: string): string {
  const trimmed = environmentId.trim()
  if (!trimmed) {
    return ''
  }
  const quoted = quotePosixDoubleQuotedUnlessPlain(trimmed)
  return trimmed.startsWith('-') ? `--environment=${quoted}` : `--environment ${quoted}`
}

export function customAcpFocusWarning(sessionId: string): string {
  return `Chat ${sessionId} is running, but no Orca window was available to focus it. Select the tab in Orca to view it.`
}

export function customCliFocusWarning(handle: string, serverFlag?: string | null): string {
  const switchCmd = serverFlag
    ? `orca terminal switch ${serverFlag} --terminal ${handle}`
    : `orca terminal switch --terminal ${handle}`
  return `Terminal ${handle} is running, but no Orca window was available to focus it. Run \`${switchCmd}\` to ask Orca to show it.`
}

/** Combine non-empty warning lines while avoiding exact duplicates. */
export function mergeLaunchWarnings(...parts: (string | undefined)[]): string | undefined {
  const lines: string[] = []
  for (const part of parts) {
    if (!part) {
      continue
    }
    for (const line of part.split('\n')) {
      const trimmed = line.trim()
      if (trimmed && !lines.includes(trimmed)) {
        lines.push(trimmed)
      }
    }
  }
  return lines.length > 0 ? lines.join('\n') : undefined
}

/** Remove an earlier host-side focus warning once a local desktop reveal succeeded, keeping other warnings. */
export function withoutLaunchWarning(
  warning: string | undefined,
  removed: string
): string | undefined {
  if (!warning) {
    return undefined
  }
  const kept = warning
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== removed)
  return kept.length > 0 ? kept.join('\n') : undefined
}
