import type { TuiAgent } from '../catalog/tui-agent'

export type OpenCodeDuplicateInstall = {
  duplicate: boolean
  major: 1 | 2 | null
}

export const OPENCODE_INSTALL_NOT_DUPLICATE: OpenCodeDuplicateInstall = {
  duplicate: false,
  major: null
}

export type OpenCodeDuplicateFacts = {
  bothFound: boolean
  sameFile: boolean
  aliasSameInstall: boolean
  opencodeVersion: string | null
  opencode2Version: string | null
}

function openCodeMajor(version: string | null): 1 | 2 | null {
  const major = version?.split('.')[0]
  return major === '1' ? 1 : major === '2' ? 2 : null
}

/** Same install, or the same known major, is one OpenCode. Different majors stay two agents. */
export function decideOpenCodeDuplicate(facts: OpenCodeDuplicateFacts): OpenCodeDuplicateInstall {
  if (!facts.bothFound) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  const opencodeMajor = openCodeMajor(facts.opencodeVersion)
  const opencode2Major = openCodeMajor(facts.opencode2Version)
  if (opencodeMajor && opencode2Major) {
    return opencodeMajor === opencode2Major
      ? { duplicate: true, major: opencodeMajor }
      : OPENCODE_INSTALL_NOT_DUPLICATE
  }
  if (facts.sameFile || facts.aliasSameInstall) {
    return { duplicate: true, major: opencodeMajor ?? opencode2Major }
  }
  return OPENCODE_INSTALL_NOT_DUPLICATE
}

function visibleOpenCodeId(
  agents: readonly string[],
  preferred: string | null | undefined,
  major: 1 | 2 | null
): 'opencode' | 'opencode2' {
  if ((preferred === 'opencode' || preferred === 'opencode2') && agents.includes(preferred)) {
    return preferred
  }
  if (major === 1 && agents.includes('opencode')) {
    return 'opencode'
  }
  return agents.includes('opencode2') ? 'opencode2' : 'opencode'
}

/** The OpenCode id a duplicate install should hide, or null when both stay listed. */
export function hiddenDuplicateOpenCodeId(
  agents: readonly string[],
  install: OpenCodeDuplicateInstall | null | undefined,
  preferred?: TuiAgent | 'blank' | null
): 'opencode' | 'opencode2' | null {
  if (!install?.duplicate || !agents.includes('opencode') || !agents.includes('opencode2')) {
    return null
  }
  return visibleOpenCodeId(agents, preferred, install.major) === 'opencode'
    ? 'opencode2'
    : 'opencode'
}

/** Drop the extra OpenCode id from a picker list. The detection inventory stays complete. */
export function collapseDuplicateOpenCodeAgents<T extends string>(
  agents: readonly T[],
  install: OpenCodeDuplicateInstall | null | undefined,
  preferred?: TuiAgent | 'blank' | null
): T[] {
  const drop = hiddenDuplicateOpenCodeId(agents, install, preferred)
  return drop ? agents.filter((agent) => agent !== drop) : [...agents]
}
