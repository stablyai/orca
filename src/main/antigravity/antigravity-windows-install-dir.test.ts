import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveCliCommand } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveAcpLaunchCommand } from '../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

describe('Windows agy install directory discovery', () => {
  it('finds agy.exe under AppData/Local/agy/bin when PATH omits it', () => {
    const home = makeTempDir('topo-agy-win-fallback-')
    const agyExe = join(home, 'AppData', 'Local', 'agy', 'bin', 'agy.exe')
    mkdirSync(join(home, 'AppData', 'Local', 'agy', 'bin'), { recursive: true })
    writeFileSync(agyExe, '')

    expect(resolveCliCommand('agy', { platform: 'win32', pathEnv: '', homePath: home })).toBe(
      agyExe
    )
  })

  it('prefers an explicit PATH entry over the Windows fallback directory', () => {
    const home = makeTempDir('topo-agy-win-path-')
    const pathBin = join(home, 'custom-bin')
    const pathAgy = join(pathBin, 'agy.exe')
    const fallbackBin = join(home, 'AppData', 'Local', 'agy', 'bin')
    mkdirSync(pathBin, { recursive: true })
    mkdirSync(fallbackBin, { recursive: true })
    writeFileSync(pathAgy, '')
    writeFileSync(join(fallbackBin, 'agy.exe'), '')

    expect(resolveCliCommand('agy', { platform: 'win32', pathEnv: pathBin, homePath: home })).toBe(
      pathAgy
    )
  })

  it('resolves host ACP launches from a custom LocalAppData agy install on Windows', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const root = makeTempDir('topo-agy-localappdata-')
    const home = join(root, 'home')
    const localAppData = join(root, 'custom-local')
    const agyExe = join(localAppData, 'agy', 'bin', 'agy.exe')
    mkdirSync(home, { recursive: true })
    mkdirSync(join(localAppData, 'agy', 'bin'), { recursive: true })
    writeFileSync(agyExe, '')

    const resolved = resolveAcpLaunchCommand(
      ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec,
      { PATH: '', LocalAppData: localAppData },
      { homePath: home, dataDirectory: null }
    )
    expect(resolved.command).toBe(agyExe)
  })

  it('ignores relative LOCALAPPDATA values and deduplicates the default Windows path', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const root = makeTempDir('topo-agy-dirs-')
    const hostSpec = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec
    const defaultLocal = join(root, 'AppData', 'Local')

    expect(
      hostSpec.installDirectories({ env: { LOCALAPPDATA: 'relative\\path' }, homePath: root })
    ).toEqual([
      join(defaultLocal, 'agy', 'bin'),
      join(root, '.gemini', 'bin'),
      join(root, '.local', 'bin')
    ])

    expect(
      hostSpec.installDirectories({ env: { LOCALAPPDATA: defaultLocal }, homePath: root })
    ).toEqual([
      join(defaultLocal, 'agy', 'bin'),
      join(root, '.gemini', 'bin'),
      join(root, '.local', 'bin')
    ])
  })

  it('keeps only ~/.gemini/bin and ~/.local/bin on non-Windows hosts', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const home = '/home/tester'
    expect(
      ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec.installDirectories({
        env: { LOCALAPPDATA: '/ignored' },
        homePath: home
      })
    ).toEqual([join(home, '.gemini', 'bin'), join(home, '.local', 'bin')])
  })
})
