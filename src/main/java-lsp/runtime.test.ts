import { realpathSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, delimiter } from 'node:path'
import { expect, it } from 'vitest'
import { javaPathKey } from '../../shared/java-path'
import { configuration, javaLaunch } from './runtime'

it('maps Windows drive URIs without folding ordinary POSIX paths', () => {
  expect(javaPathKey('C:\\Project A\\Demo.java')).toBe(javaPathKey('/c:/Project A/Demo.java'))
  expect(javaPathKey('D:/Project A/Demo.java')).not.toBe(javaPathKey('/c:/Project A/Demo.java'))
  expect(javaPathKey('/demo/Test.java')).not.toBe(javaPathKey('/demo/test.java'))
})

it('selects the matching Equinox configuration', () => {
  expect(configuration('win32', 'x64')).toBe('config_win')
  expect(configuration('darwin', 'arm64')).toBe('config_mac_arm')
  expect(configuration('linux', 'x64')).toBe('config_linux')
  expect(configuration('linux', 'arm64')).toBe('config_linux_arm')
})

it('resolves absolute installations with spaces and never launches a project script', async () => {
  const tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'Orca path Ω ')))
  try {
    const jdk = join(tmp, 'jdk')
    const home = join(tmp, 'language server')
    const bin = join(jdk, 'bin')
    const conf = join(home, configuration(process.platform, process.arch))
    const plugins = join(home, 'plugins')
    for (const dir of [bin, conf, plugins, join(home, 'bin')]) {
      mkdirSync(dir, { recursive: true })
    }
    const ext = process.platform === 'win32' ? '.exe' : ''
    for (const name of ['java', 'javac']) {
      writeFileSync(join(bin, name + ext), '', { mode: 0o755 })
    }
    writeFileSync(join(home, 'bin', process.platform === 'win32' ? 'jdtls.bat' : 'jdtls'), '')
    writeFileSync(join(conf, 'config.ini'), '')
    const jar = join(plugins, 'org.eclipse.equinox.launcher_1.0.jar')
    writeFileSync(jar, '')
    const env = { PATH: ['.', bin, join(home, 'bin')].join(delimiter) }
    const launch = await javaLaunch(tmp, env)
    expect(launch.executable).toBe(join(bin, `java${ext}`))
    expect(launch.args[launch.args.indexOf('-jar') + 1]).toBe(jar)
    expect(await javaLaunch(tmp, { JAVA_HOME: jdk, JDTLS_HOME: home })).toEqual(launch)
    await expect(javaLaunch(tmp, { PATH: '.' })).rejects.toThrow('JAVA_HOME')
    await expect(javaLaunch(tmp, { ...env, JDTLS_HOME: './untrusted' })).rejects.toThrow('absolute')
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
