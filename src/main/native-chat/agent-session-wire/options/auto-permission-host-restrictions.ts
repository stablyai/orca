import { readFile } from 'node:fs/promises'

/** Only check on refusal. The kernel setting can explain agy's missing Auto choice,
 * but a profile can exempt the binary, so it cannot prove why the choice is missing. */
export async function autoPermissionHostRestrictions(
  agent: string
): Promise<{ appArmorRestrictsUserns?: true }> {
  if (agent !== 'antigravity' || process.platform !== 'linux') {
    return {}
  }
  const setting = await readFile(
    '/proc/sys/kernel/apparmor_restrict_unprivileged_userns',
    'utf8'
  ).catch(() => undefined)
  return setting?.trim() === '1' ? { appArmorRestrictsUserns: true } : {}
}
