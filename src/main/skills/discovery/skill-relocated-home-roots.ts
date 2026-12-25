import { realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import { resolveHermesActiveProfileHome } from '../../../shared/hermes/hermes-active-profile-home'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import type { SkillScanRoot } from './skill-discovery-sources'

// A home on an unresponsive mount must not hold up every other root; unanswered homes stay as they are.
const HOME_CHECK_TIMEOUT_MS = 1_000

/** A relocated home that links back to the default one (a managed Claude account's `skills`) is
 *  one folder: scan it once, for the owner and the agents that borrow it. */
async function withoutLinkedDefaultHomes(
  roots: readonly SkillScanRoot[]
): Promise<SkillScanRoot[]> {
  const defaults = roots.filter((root) => root.readers === 'borrowers')
  if (defaults.length === 0) {
    return [...roots]
  }
  const real = (path: string) => realpath(path).catch(() => path)
  const linked = new Set<SkillScanRoot>()
  await Promise.all(
    defaults.map(async (fallback) => {
      const relocated = roots.find(
        (root) => root.readers === 'owner' && root.owner === fallback.owner
      )
      if (!relocated) {
        return
      }
      const paths = await withTimeoutResult(
        Promise.all([real(relocated.path), real(fallback.path)]),
        HOME_CHECK_TIMEOUT_MS
      )
      if (paths.ok && paths.value[0] === paths.value[1]) {
        linked.add(fallback).add(relocated)
      }
    })
  )
  return roots.flatMap((root) => {
    if (!linked.has(root)) {
      return [root]
    }
    if (root.readers === 'borrowers') {
      return []
    }
    const { readers: _readers, ...shared } = root
    return [shared]
  })
}

/** Hermes keeps skills per profile, so its home root follows the sticky `active_profile`. */
export async function withHermesActiveProfile(
  roots: readonly SkillScanRoot[]
): Promise<SkillScanRoot[]> {
  return Promise.all(
    roots.map(async (root) => {
      // Reading the marker on a WSL share could start a stopped distro.
      if (root.id !== 'home-hermes' || wslDistroForPath(root.path)) {
        return root
      }
      const home = await withTimeoutResult(
        resolveHermesActiveProfileHome(dirname(root.path)),
        HOME_CHECK_TIMEOUT_MS
      )
      return home.ok ? { ...root, path: join(home.value, 'skills') } : root
    })
  )
}

export async function resolveRelocatedHomes(
  roots: readonly SkillScanRoot[]
): Promise<SkillScanRoot[]> {
  return withoutLinkedDefaultHomes(await withHermesActiveProfile(roots))
}
