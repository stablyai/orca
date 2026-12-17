// Installs Homebrew owns: they move only to the version its formula or cask serves.

import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import type { AgentCliReleaseSource } from './agent-cli-latest-release'

export type HomebrewKeg = { keg: string; cask: boolean }

/** The kegs through which Homebrew, not the agent's publisher, delivers an install's updates. */
export type HomebrewDelivery = {
  formulae?: readonly string[]
  casks?: readonly string[]
  /** The first version Homebrew's keg carries; an older install under its name follows the publisher's tap. */
  since?: string
  /** The CLI's own update command runs brew for this install; otherwise the user runs `brew upgrade`. */
  ownUpdateRunsBrew?: (realPath: string) => boolean
}

export function homebrewOwner(realPath: string): HomebrewKeg | null {
  const owner = /\/(Caskroom|Cellar)\/([^/]+)\//.exec(realPath.replaceAll('\\', '/'))
  return owner ? { keg: owner[2], cask: owner[1] === 'Caskroom' } : null
}

// Only the agent's own keg counts: a mise or Volta shim on PATH resolves into that manager's keg.
export function deliveringKeg(
  delivery: HomebrewDelivery,
  installed: string,
  realPath: string
): HomebrewKeg | null {
  const owner = homebrewOwner(realPath)
  const kegs = owner?.cask ? delivery.casks : delivery.formulae
  if (!owner || !kegs?.includes(owner.keg)) {
    return null
  }
  return delivery.since && compareAppVersions(installed, delivery.since) < 0 ? null : owner
}

export const homebrewUpgradeCommand = ({ keg, cask }: HomebrewKeg): string =>
  `brew upgrade ${cask ? '--cask ' : ''}${keg}`

export const homebrewReleaseSource = ({ keg, cask }: HomebrewKeg): AgentCliReleaseSource =>
  cask ? { kind: 'homebrew-cask', cask: keg } : { kind: 'homebrew-formula', formula: keg }
