import type { ValidDiscoveredPlugin } from './plugin-discovery'

/** Each skill a plugin adds. Why the declared paths when its names weren't read (a folder
 *  briefly unreadable): the list still says it adds skills, so approval still warns about them. */
export function projectPluginSkills(
  plugin: Pick<ValidDiscoveredPlugin, 'skills' | 'manifest'>
): { name: string; detail: string }[] {
  const skills =
    plugin.skills ??
    plugin.manifest.contributes.skills.map(({ path, providers }) => ({ name: path, providers }))
  return skills.map((skill) => ({ name: skill.name, detail: skill.providers?.join(', ') ?? '' }))
}
