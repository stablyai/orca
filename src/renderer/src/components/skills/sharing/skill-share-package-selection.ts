import type { ManagedSkillInstall } from '#shared/skills/installation/skill-install-contract'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import type { DiscoveredSkill } from '#shared/skills/discovery/skills'

function skillScope(skill: DiscoveredSkill): ManagedSkillInstall['scope'] | null {
  return skill.sourceKind === 'home' ? 'global' : skill.sourceKind === 'repo' ? 'workspace' : null
}

// Same-named skills in other workspaces are different skills; unread installs fall back to the name.
function isInstalledCopy(install: ManagedSkillInstall, skill: DiscoveredSkill): boolean {
  return (
    install.name === skill.name &&
    (install.discoveredSkillIds === undefined || install.discoveredSkillIds.includes(skill.id))
  )
}

/** `undecided`: no match, but a distro that wasn't running may hold one. */
export type SkillShareInstallLookup = { install: ManagedSkillInstall | null; undecided: boolean }

export async function lookUpSkillShareInstall(
  skills: readonly DiscoveredSkill[]
): Promise<SkillShareInstallLookup> {
  try {
    const operation = await window.api.skills.listManagedInstalls()
    if (operation.status === 'ok') {
      const install = matchingManagedSkillShareInstall(skills, operation.value)
      return { install, undecided: !install && operation.value.some((entry) => entry.unchecked) }
    }
  } catch (cause) {
    console.warn('[skills] managed install lookup failed during share:', cause)
  }
  return { install: null, undecided: false }
}

function matchingManagedSkillShareInstall(
  skills: readonly DiscoveredSkill[],
  listed: ManagedSkillInstall[]
): ManagedSkillInstall | null {
  if (skills.length === 0) {
    return null
  }
  // An install in a stopped distro may be gone, so it counts only for skills from that distro.
  const installs = listed.filter(
    ({ unchecked }) =>
      !unchecked ||
      skills.every(
        (skill) =>
          parseWslUncPath(skill.directoryPath)?.distro.toLowerCase() ===
          unchecked.distro.toLowerCase()
      )
  )
  if (skills.length === 1) {
    const scope = skillScope(skills[0])
    const matches = installs.filter(
      (install) =>
        isInstalledCopy(install, skills[0]) &&
        install.scope === scope &&
        install.state !== 'missing' &&
        !install.bundleDigest
    )
    if (matches.length === 1) {
      return matches[0]
    }
    if (matches.length > 1) {
      return null
    }
  }
  const scope = skillScope(skills[0])
  if (!scope || skills.some((skill) => skillScope(skill) !== scope)) {
    return null
  }
  const selectedNames = new Set(skills.map((skill) => skill.name))
  const groups = new Map<string, ManagedSkillInstall[]>()
  for (const install of installs) {
    if (install.scope !== scope || install.state === 'missing' || !install.bundleDigest) {
      continue
    }
    const key = [
      install.packageId,
      install.versionId,
      install.destinationIdentity,
      install.bundleDigest
    ].join('\0')
    const group = groups.get(key) ?? []
    group.push(install)
    groups.set(key, group)
  }
  const matches = [...groups.values()].filter(
    (group) =>
      group.length === selectedNames.size &&
      group.every((install) => selectedNames.has(install.name)) &&
      new Set(group.map((install) => install.name)).size === group.length &&
      group.every((install) => skills.some((skill) => isInstalledCopy(install, skill)))
  )
  return matches.length === 1 ? (matches[0][0] ?? null) : null
}
