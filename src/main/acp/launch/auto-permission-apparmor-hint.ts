import { readFile } from 'node:fs/promises'

const APPARMOR_USERNS_SETTING = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns'

/** agy omits Auto without a reason when AppArmor blocks its sandbox. A profile can exempt agy, so
 *  the setting only makes this a possible cause. */
export async function autoPermissionAppArmorHint(agent: string): Promise<string | undefined> {
  if (agent !== 'antigravity' || process.platform !== 'linux') {
    return undefined
  }
  const setting = await readFile(APPARMOR_USERNS_SETTING, 'utf8').catch(() => '')
  return setting.trim() === '1'
    ? 'AppArmor on this Linux computer restricts unprivileged user namespaces, which may be the cause.'
    : undefined
}
