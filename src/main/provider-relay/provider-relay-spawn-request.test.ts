import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { resolveAppImageExtractedRoot } from '../cli/appimage/appimage-extracted-root'
import { DaemonClient } from '../daemon/transport/client/daemon-client'
import { providerRelaySpawnSpec } from './provider-relay-spawn-request'

function payload(file: string, content = ''): string {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content, { mode: 0o755 })
  return file
}

function appImageRelay() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-relay-')))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const appImagePath = join(dir, 'Orca.AppImage')
  writeFileSync(appImagePath, Buffer.from('7f454c4600000000414902', 'hex'), { mode: 0o755 })
  const mount = join(dir, '.mount_orca')
  const resources = join(mount, 'resources')
  payload(join(mount, 'AppRun'))
  payload(join(resources, 'package-type'), 'AppImage')
  const env = { ...process.env, APPIMAGE: appImagePath, APPDIR: mount, XDG_CACHE_HOME: dir }
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: 'linux' },
      execPath: { value: payload(join(mount, 'orca-ide')) },
      resourcesPath: { value: resources },
      env: { value: env }
    })
  )
  installFakeAppEnvironment({
    isPackaged: () => true,
    getVersion: () => '1.0.0',
    getAppPath: () => join(resources, 'app.asar')
  })
  const root = resolveAppImageExtractedRoot({ appImagePath })!
  const copy = join(root.rootPath, 'resources')
  payload(root.payloadLauncherPath)
  payload(join(copy, 'node-runtime/bin/node'))
  payload(join(copy, 'app.asar.unpacked/out/main/daemon-entry.js'))
  const stamp = payload(join(copy, 'app.asar.unpacked/out/package.json'), '{"version":"1.0.0"}')
  const client = new DaemonClient({ socketPath: '', tokenPath: '' })
  vi.spyOn(client, 'getDaemonIdentity').mockReturnValue({
    pid: 1,
    startedAtMs: 1,
    launchNonce: 'daemon',
    providerRelay: true
  })
  const spec = (args: string[] = []) =>
    providerRelaySpawnSpec({ command: 'claude', args, cwd: dir }, client, '1.0.0', {
      inheritedEnv: {}
    })
  return { resources, copy, stamp, spec }
}

describe.skipIf(process.platform === 'win32')('AppImage relay resources', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('only runs an executable wrapper from the current extracted generation', () => {
    const { resources, copy, stamp, spec } = appImageRelay()
    const mounted = payload(join(resources, 'bin/orca-provider-exec'))
    const wrapper = join(copy, 'bin/orca-provider-exec')
    expect(spec()?.ownerExecutable).toBe(mounted)
    symlinkSync(mounted, wrapper)
    expect(spec()?.ownerExecutable).toBe(mounted)
    rmSync(wrapper)
    writeFileSync(wrapper, '', { mode: 0o644 })
    expect(spec()?.ownerExecutable).toBe(mounted)
    rmSync(wrapper)
    payload(wrapper)
    expect(spec()?.ownerExecutable).toBe(wrapper)
    writeFileSync(stamp, '{"version":"2.0.0"}')
    expect(spec()?.ownerExecutable).toBe(mounted)
  })

  it('moves only the bundled visuals plugin off the mount when its copy is complete', () => {
    const { resources, copy, spec } = appImageRelay()
    payload(join(copy, 'bin/orca-provider-exec'))
    const mounted = join(resources, 'native-chat-visuals')
    const plugin = join(copy, 'native-chat-visuals')
    const args = ['--plugin-dir', '/user/plugin', '--plugin-dir', mounted]
    payload(join(plugin, '.claude-plugin/plugin.json'), '{}')
    expect(spec(args)?.args).toEqual(args)
    payload(join(plugin, 'skills/orca-chat-visuals/SKILL.md'))
    expect(spec(args)?.args).toEqual(['--plugin-dir', '/user/plugin', '--plugin-dir', plugin])
    expect(spec([`--plugin-dir=${mounted}`])?.args).toEqual([`--plugin-dir=${plugin}`])
  })
})
