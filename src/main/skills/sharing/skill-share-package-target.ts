import { createHash, randomUUID } from 'node:crypto'
import type { SkillCloudVersion } from '#shared/skills/sharing/skill-cloud-contract'
import { SKILL_SHARE_NAME_TAKEN_ERROR } from '#shared/skills/sharing/skill-sharing-contract'
import type { SkillCloudService } from '../cloud/skill-cloud-package-service'
import { SkillCloudRequestError } from '../cloud/skill-cloud-request-error'

const MAX_BUNDLE_NAME = 64
const SUFFIX_LENGTH = 8
const SUFFIXED_NAME_ATTEMPTS = 2

type SkillSharePackageTarget = { bundleName: string; packageId?: string }

/** The caller's live package with this name, null when the name is free, undefined when signed out. */
export async function findOwnedSharePackageId(
  cloud: Pick<SkillCloudService, 'findOwnedPackageId'>,
  bundleName: string
): Promise<string | null | undefined> {
  const owned = await cloud.findOwnedPackageId(bundleName, {}).catch((error: unknown) => {
    throw error instanceof SkillCloudRequestError && error.code === 'skill_package_name_taken'
      ? new Error(SKILL_SHARE_NAME_TAKEN_ERROR, { cause: error })
      : error
  })
  return owned.status === 'ok' ? owned.value : undefined
}

function isNameTaken(error: unknown): boolean {
  return error instanceof Error && error.message === SKILL_SHARE_NAME_TAKEN_ERROR
}

function skillSetKey(skillNames: readonly string[]): string {
  return JSON.stringify([...skillNames].sort())
}

/** Names only this set of skills derives, so sharing the set again finds the same package. */
function suffixedBundleNames(bundleName: string, skillNames: readonly string[]): string[] {
  const digest = createHash('sha256').update(skillSetKey(skillNames)).digest('hex')
  const head = bundleName.slice(0, MAX_BUNDLE_NAME - SUFFIX_LENGTH - 1).replace(/[-.]+$/, '')
  return Array.from({ length: SUFFIXED_NAME_ATTEMPTS }, (_, attempt) => {
    const start = attempt * SUFFIX_LENGTH
    return `${head}-${digest.slice(start, start + SUFFIX_LENGTH)}`
  })
}

function newestVersionHasSkills(
  versions: readonly SkillCloudVersion[],
  skillNames: readonly string[]
): boolean {
  // The API doesn't promise an order; versions tied for newest must all match.
  const newest = Math.max(...versions.map((version) => Date.parse(version.createdAt)))
  const latest = versions.filter((version) => Date.parse(version.createdAt) === newest)
  const expected = skillSetKey(skillNames)
  return (
    latest.length > 0 &&
    latest.every(({ manifest }) => {
      const names =
        'skills' in manifest ? manifest.skills.map((skill) => skill.name) : [manifest.name]
      return skillSetKey(names) === expected
    })
  )
}

/** A managed install's package may already use a suffixed name; publishing must not rename it. */
async function managedBundleName(
  cloud: Pick<SkillCloudService, 'getPackage'>,
  packageId: string,
  bundleName: string,
  skillNames: readonly string[]
): Promise<string> {
  try {
    const details = await cloud.getPackage(packageId, {})
    if (
      details.status === 'ok' &&
      suffixedBundleNames(bundleName, skillNames).includes(details.value.name)
    ) {
      return details.value.name
    }
  } catch (error) {
    // The package is already chosen, so a failed read can't redirect another link.
    console.warn('[skills] could not read the name of a managed skill bundle:', error)
  }
  return bundleName
}

/**
 * Chooses the package for a bundle whose name Orca derived from its first skill and count.
 * Different sets can derive one name, and existing links follow a package's newest version,
 * so a package is reused only for the set it already holds.
 */
export async function resolveDerivedBundleTarget(
  cloud: Pick<SkillCloudService, 'findOwnedPackageId' | 'getPackage'>,
  input: { bundleName: string; packageId?: string; skillNames: readonly string[] }
): Promise<SkillSharePackageTarget> {
  const { bundleName, packageId, skillNames } = input
  if (skillNames.length < 2) {
    return { bundleName, packageId }
  }
  if (packageId) {
    return {
      bundleName: await managedBundleName(cloud, packageId, bundleName, skillNames),
      packageId
    }
  }
  let freeName: string | null = null
  for (const name of [bundleName, ...suffixedBundleNames(bundleName, skillNames)]) {
    let ownedId: string | null | undefined
    try {
      ownedId = await findOwnedSharePackageId(cloud, name)
    } catch (error) {
      if (name !== bundleName && isNameTaken(error)) {
        continue
      }
      throw error
    }
    if (ownedId === null) {
      freeName ??= name
      if (name === bundleName) {
        // This set may still have a suffixed package from before the plain name was freed.
        continue
      }
      break
    }
    const details = ownedId === undefined ? null : await cloud.getPackage(ownedId, {})
    if (ownedId === undefined || details?.status !== 'ok') {
      // Preview works signed out; a new id can't replace a package, and publish handles sign-in.
      return { bundleName, packageId: randomUUID() }
    }
    if (newestVersionHasSkills(details.value.versions, skillNames)) {
      return { bundleName: name, packageId: ownedId }
    }
  }
  if (!freeName) {
    throw new Error(SKILL_SHARE_NAME_TAKEN_ERROR)
  }
  return { bundleName: freeName, packageId: randomUUID() }
}
