import { access, constants, readdir, realpath, stat } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

export function configuration(platform: NodeJS.Platform, arch: string): string {
  if (platform === 'win32') {
    return 'config_win'
  }
  if (platform !== 'darwin' && platform !== 'linux') {
    throw new Error('Unsupported desktop platform')
  }
  return `config_${platform === 'darwin' ? 'mac' : 'linux'}${arch === 'arm64' ? '_arm' : ''}`
}

async function file(path: string, executable = false): Promise<boolean> {
  try {
    if (executable) {
      await access(path, constants.X_OK)
    }
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function findJdk(env: NodeJS.ProcessEnv, dirs: string[]) {
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const bins = env.JAVA_HOME ? [join(env.JAVA_HOME, 'bin')] : dirs
  for (const bin of bins) {
    const java = join(bin, `java${suffix}`)
    if (
      isAbsolute(bin) &&
      (await file(java, true)) &&
      (await file(join(bin, `javac${suffix}`), true))
    ) {
      return java
    }
  }
  throw new Error('Set JAVA_HOME to a JDK installation (Java 21 or newer) and restart Orca.')
}

async function* installations(env: NodeJS.ProcessEnv, dirs: string[]) {
  if (env.JDTLS_HOME) {
    if (!isAbsolute(env.JDTLS_HOME)) {
      throw new Error('JDTLS_HOME must be an absolute directory')
    }
    yield env.JDTLS_HOME
    return
  }
  for (const dir of dirs) {
    for (const name of process.platform === 'win32'
      ? ['jdtls.bat', 'jdtls.cmd', 'jdtls.exe', 'jdtls']
      : ['jdtls']) {
      const launcher = join(dir, name)
      if (await file(launcher)) {
        const parent = dirname(dirname(await realpath(launcher)))
        yield parent
        yield join(parent, 'libexec')
      }
    }
  }
  yield join(homedir(), '.local', 'share', 'jdtls')
  if (process.platform === 'win32') {
    for (const base of [env.LOCALAPPDATA, env.ProgramFiles]) {
      if (base && isAbsolute(base)) {
        yield join(base, 'jdtls')
      }
    }
    yield join(homedir(), 'scoop', 'apps', 'jdtls', 'current')
  } else {
    yield* [
      '/opt/homebrew/opt/jdtls/libexec',
      '/usr/local/opt/jdtls/libexec',
      '/usr/share/java/jdtls',
      '/usr/share/jdtls',
      '/usr/lib/jdtls',
      '/opt/jdtls'
    ]
  }
}

export async function javaLaunch(data: string, env: NodeJS.ProcessEnv = process.env) {
  const dirs = (env.PATH ?? '')
    .split(delimiter)
    .map((d) => d.replace(/^"|"$/g, ''))
    .filter((d) => isAbsolute(d) && !d.startsWith('\\\\'))
  const executable = await findJdk(env, dirs)
  const config = configuration(process.platform, process.arch)
  for await (const home of installations(env, dirs)) {
    const shared = join(home, config)
    const plugins = join(home, 'plugins')
    if (!(await file(join(shared, 'config.ini')))) {
      continue
    }
    const jar = (await readdir(plugins)).find((name) =>
      /^org\.eclipse\.equinox\.launcher(?:_[^/]+)?\.jar$/.test(name)
    )
    if (!jar) {
      continue
    }
    const args = [
      '-Xms64m',
      '-Xmx768m',
      '-XX:+UseSerialGC',
      '-Declipse.application=org.eclipse.jdt.ls.core.id1',
      '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Dosgi.bundles.defaultStartLevel=4',
      '-Dosgi.checkConfiguration=true',
      `-Dosgi.sharedConfiguration.area=${pathToFileURL(shared).href}`,
      '-Dosgi.sharedConfiguration.area.readOnly=true',
      '-Dosgi.configuration.cascaded=true',
      '-Djava.import.generatesMetadataFilesAtProjectRoot=false',
      '--add-modules=ALL-SYSTEM',
      '--add-opens=java.base/java.util=ALL-UNNAMED',
      '--add-opens=java.base/java.lang=ALL-UNNAMED',
      '-jar',
      join(plugins, jar),
      '-configuration',
      join(data, 'configuration'),
      '-data',
      join(data, 'workspace')
    ]
    return { executable, args }
  }
  throw new Error(
    `Set JDTLS_HOME to the Eclipse JDT LS directory containing plugins and ${config}, then restart Orca.`
  )
}
