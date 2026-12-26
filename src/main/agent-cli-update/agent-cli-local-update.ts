import type { UpdaterRun } from './agent-cli-updater-process'
import { installedVersion } from './agent-cli-installed-version'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  hasNativeExecutableMagic,
  readFileHead
} from '../../shared/shell/launch/cli-runtime-pairing-inputs'
import { latestAgentCliReleaseWithFreshness } from './agent-cli-latest-release'
import type { OwnAgentCli } from './agent-cli-own-install'

export type LocalAgent = 'codex' | 'opencode2'
const shim = '#!/bin/sh\nexec "$(dirname "$0")/opencode" "$@"\n'
const forbidden =
  /^(dyld_|ld_|node_options|node_path|bash_env|env$|npm_|codex_managed_|opencode_(install|bin|upgrade|test_home))/i

export function stable(agent: LocalAgent, version: string) {
  return /^\d+\.\d+\.\d+$/.test(version) && (agent === 'codex' || version.startsWith('2.'))
}

export async function localTarget(agent: LocalAgent) {
  const release = await latestAgentCliReleaseWithFreshness({
    kind: 'npm',
    package: agent === 'codex' ? '@openai/codex' : '@opencode/cli'
  })
  return release.fresh && release.value && stable(agent, release.value) ? release.value : null
}

function requireLayout(ok: unknown): asserts ok {
  if (!ok) {
    throw new Error('Unverified local CLI layout')
  }
}

async function absent(path: string) {
  return lstat(path).then(() => false, isDefinitiveAbsence)
}

async function layout(agent: LocalAgent, cli: OwnAgentCli) {
  const home = homedir()
  const { env, program, realPath, packageManager: manager } = cli
  requireLayout(env.HOME === home && !cli.managedPackage && !cli.unwritableDirectory)
  requireLayout(!Object.keys(env).some((key) => forbidden.test(key)))
  const dirs = new Set<string>()
  const stamps: string[] = []
  async function owned(path: string, link?: string) {
    requireLayout(path.startsWith(home + '/') && path.split('/').length < 32)
    for (let dir = dirname(path); !dirs.has(dir); dir = dirname(dir)) {
      const stat = await lstat(dir)
      requireLayout(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o022))
      requireLayout(stat.mode & 0o200)
      dirs.add(dir)
      if (dir === home) {
        break
      }
    }
    const file = await lstat(path)
    requireLayout(file.uid === process.getuid?.())
    stamps.push([path, file.dev, file.ino, file.ctimeMs, file.size].join(':'))
    if (link) {
      requireLayout(file.isSymbolicLink() && (await readlink(path)) === link)
    } else {
      requireLayout(file.isFile() && !(file.mode & 0o6022) && file.nlink === 1)
      requireLayout(path.endsWith('.json') || file.mode & 0o100)
    }
  }
  async function native(path: string) {
    await owned(path)
    const head = await readFileHead(path, 4)
    requireLayout(hasNativeExecutableMagic(head))
    requireLayout(process.platform === 'darwin' ? [0xcf, 0xca].includes(head[0]) : head[0] === 0x7f)
  }
  async function manifest(path: string) {
    await owned(path)
    return JSON.parse(Buffer.from(await readFileHead(path, 65536)).toString())
  }
  const bin = dirname(program)
  const child = { ...env, PATH: bin + ':' + env.PATH }
  if (agent === 'opencode2') {
    requireLayout(program === join(home, '.opencode/bin/opencode2') && realPath === program)
    await owned(program)
    requireLayout(Buffer.from(await readFileHead(program, 64)).toString() === shim)
    requireLayout((await absent(program + '.cmd')) && (await absent(program + '.exe')))
    const binary = join(bin, 'opencode')
    await native(binary)
    return { program: binary, env: child, stamps, version: undefined }
  }
  const prefix = join(home, '.local')
  const pkg = join(prefix, 'lib/node_modules/@openai/codex')
  requireLayout(process.platform === 'darwin' && process.arch === 'arm64')
  requireLayout(program === join(prefix, 'bin/codex') && realPath === join(pkg, 'bin/codex.js'))
  requireLayout(manager?.kind === 'npm' && manager.link === program && manager.commandOnPath)
  requireLayout(manager.managerOnPath && (await absent(join(pkg, '../../.modules.yaml'))))
  await owned(program, relative(bin, realPath))
  await owned(realPath)
  const node = await realpath(join(bin, 'node'))
  const tools = dirname(node)
  requireLayout(node === join(tools, 'node'))
  if (tools !== bin) {
    await owned(join(bin, 'node'), node)
    await owned(join(bin, 'npm'), join(tools, 'npm'))
  }
  await native(node)
  const npm = join(tools, '../lib/node_modules/npm/bin/npm-cli.js')
  await owned(join(tools, 'npm'), relative(tools, npm))
  await owned(npm)
  const platform = join(pkg, 'node_modules/@openai/codex-darwin-arm64')
  const root = join(platform, 'vendor/aarch64-apple-darwin')
  const { name, version } = await manifest(join(pkg, 'package.json'))
  const payload = await manifest(join(platform, 'package.json'))
  const meta = await manifest(join(root, 'codex-package.json'))
  requireLayout(name === '@openai/codex' && typeof version === 'string' && stable(agent, version))
  requireLayout(payload.name === name && payload.version === version + '-darwin-arm64')
  requireLayout(meta.version === version && meta.entrypoint === 'bin/codex')
  const binary = join(root, 'bin/codex')
  await native(binary)
  Object.assign(child, {
    PATH: tools + ':' + child.PATH,
    npm_config_prefix: prefix,
    CODEX_MANAGED_PACKAGE_ROOT: pkg,
    CODEX_MANAGED_BY_NPM: '1'
  })
  return { program: binary, env: child, stamps, version }
}

export async function bindLocal(agent: LocalAgent, cli: OwnAgentCli) {
  const bound = await layout(agent, cli)
  const current = async () => {
    const next = await layout(agent, cli)
    return JSON.stringify(next.stamps) === JSON.stringify(bound.stamps)
  }
  return { ...bound, agent, current }
}

export type LocalBinding = Awaited<ReturnType<typeof bindLocal>>

export async function admitLocal(local: LocalBinding, version: string, target: string) {
  return (
    stable(local.agent, version) &&
    (!local.version || version === local.version) &&
    compareAppVersions(version, target) < 0 &&
    (await localTarget(local.agent)) === target &&
    (await local.current())
  )
}

export async function verifyLocal(
  local: LocalBinding,
  cli: OwnAgentCli,
  found: OwnAgentCli | null,
  target: string,
  result: UpdaterRun
) {
  if (result.code !== 0 || result.timedOut || result.stoppedBecause !== null) {
    return { ok: false as const, output: 'Update failed' }
  }
  if (found?.program === cli.program && found.realPath === cli.realPath) {
    const next = await bindLocal(local.agent, found)
    if (next.program === local.program) {
      const after = await installedVersion(local.agent, found, 'fresh', next)
      if (
        after &&
        stable(local.agent, after) &&
        (!next.version || next.version === after) &&
        compareAppVersions(after, target) >= 0
      ) {
        return { ok: true as const }
      }
    }
  }
  return { ok: false as const, output: "Couldn't verify update" }
}
