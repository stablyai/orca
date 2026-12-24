import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

type IniValues = ReadonlyMap<string, string>

/** The AVD's config.ini, found the way the emulator finds it; null when it can't be read. */
export async function readAvdConfig(avdName: string): Promise<IniValues | null> {
  for (const root of avdRoots()) {
    const entry = await readIni(join(root, `${avdName}.ini`))
    if (!entry) {
      continue
    }
    const relativePath = entry.get('path.rel')
    const path = entry.get('path')
    return (
      // Not join(): it would drop `..` before a symlinked root is followed.
      (relativePath ? await readIni(`${root}/../${relativePath}/config.ini`) : null) ??
      (path ? await readIni(join(path, 'config.ini')) : null)
    )
  }
  return null
}

// The emulator's order (ConfigDirs::getAvdRootDirectory), checked against 37.3.10.
function avdRoots(): string[] {
  const { env } = process
  const prefsRoots = [env.ANDROID_PREFS_ROOT, env.ANDROID_SDK_HOME].filter(Boolean) as string[]
  const homes = [env.TEST_TMPDIR, env.USER_HOME, homedir()].filter(Boolean) as string[]
  return [
    ...(env.ANDROID_AVD_HOME ? [env.ANDROID_AVD_HOME] : []),
    ...prefsRoots.flatMap((root) => [join(root, 'avd'), join(root, '.android', 'avd')]),
    ...homes.map((home) => join(home, '.android', 'avd')),
    ...(env.ANDROID_EMULATOR_HOME ? [join(env.ANDROID_EMULATOR_HOME, 'avd')] : []),
    // avdmanager writes here, but the emulator ignores it, so an AVD it can start elsewhere wins.
    ...(env.ANDROID_USER_HOME ? [join(env.ANDROID_USER_HOME, 'avd')] : [])
  ]
}

async function readIni(path: string): Promise<IniValues | null> {
  const text = await readFile(path, 'utf8').catch(() => null)
  if (text === null) {
    return null
  }
  const values = new Map<string, string>()
  for (const line of text.split('\n')) {
    const separator = line.indexOf('=')
    if (separator > 0) {
      values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
    }
  }
  return values
}
