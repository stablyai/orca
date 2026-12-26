// A CLI Volta installed: its shim runs the package Volta recorded under that name, and only
// `volta install` replaces it. The CLI's own updater changes npm's copy instead, or refuses.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { z } from 'zod'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { claudeUpdateChannel } from '../claude/managed-runtime/claude-managed-runtime'
import { gajaeCodeDistTag } from '../gajae-code/gajae-code-configured-model'
import type { ManagedPackage } from './agent-cli-own-install'

const recordSchema = lazyZodSchema(() =>
  z.object({
    package: z.string().regex(/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i),
    manager: z.enum(['Npm', 'Yarn', 'Pnpm']).default('Npm')
  })
)
const packageJsonSchema = lazyZodSchema(() => z.object({ version: z.string() }))

const CLAUDE_CODE = '@anthropic-ai/claude-code'

// Volta's Windows package shim as volta-core's shim.rs writes it (`@echo off\nvolta run %~n0 %*\n`).
const VOLTA_CMD_SHIM =
  /^(?:\uFEFF)?\s*@echo off[ \t]*\r?\n\s*volta(?:\.exe)?[ \t]+run[ \t]+(?:%~n0|"%~n0")[ \t]+%\*[ \t]*\r?\n?$/i

// Only official public npm packages are looked up on registry.npmjs.org; private or repackaged
// Volta packages stay Volta-managed without sending internal package names to the public registry.
const PUBLIC_VOLTA_NPM_PACKAGES: Readonly<Record<AgentCliUpdateAgent, readonly string[]>> = {
  claude: [CLAUDE_CODE],
  codex: ['@openai/codex'],
  grok: ['@xai-official/grok'],
  opencode: ['opencode-ai', '@opencode/cli'],
  opencode2: ['@opencode/cli'],
  omp: ['@oh-my-pi/pi-coding-agent'],
  copilot: ['@github/copilot'],
  kimi: ['@moonshot-ai/kimi-code'],
  cursor: [],
  hermes: [],
  goose: [],
  aug: ['@augmentcode/auggie'],
  kilo: ['@kilocode/cli'],
  'mimo-code': ['@mimo-ai/cli'],
  'qwen-code': ['@qwen-code/qwen-code'],
  devin: [],
  codebuddy: ['@tencent-ai/codebuddy-code'],
  antigravity: [],
  dsh: ['@deepseek-ai/dsh'],
  'gajae-code': ['gajae-code', '@gajae-code/coding-agent']
}

async function readRecord(voltaHome: string, name: string) {
  const record = join(voltaHome, 'tools', 'user', 'bins', `${name}.json`)
  try {
    return recordSchema.parse(JSON.parse(await readFile(record, 'utf8')))
  } catch {
    return null
  }
}

async function isVoltaCmdShim(filePath: string): Promise<boolean> {
  const body = await readFile(filePath, 'utf8').catch(() => '')
  return VOLTA_CMD_SHIM.test(body)
}

function pathModuleFor(filePath: string) {
  return process.platform === 'win32' || filePath.includes('\\') ? win32 : posix
}

function voltaHomeFromBinPath(filePath: string): string | undefined {
  if (!filePath) {
    return undefined
  }
  const pathOps = pathModuleFor(filePath)
  const binDir = pathOps.dirname(filePath)
  return pathOps.basename(binDir).toLowerCase() === 'bin' ? pathOps.dirname(binDir) : undefined
}

// The package's own file: a CLI that overwrites itself leaves Volta's record at the old version.
// npm and Yarn share this layout (no `lib` on Windows), and Volta refuses pnpm globals.
async function packageVersion(folder: string, pkg: string): Promise<string | null> {
  for (const parent of [join(folder, 'lib'), folder]) {
    const text = await readFile(join(parent, 'node_modules', pkg, 'package.json'), 'utf8').catch(
      () => null
    )
    if (text) {
      try {
        return packageJsonSchema.parse(JSON.parse(text)).version
      } catch {
        return null
      }
    }
  }
  return null
}

export type VoltaShim = {
  /** The program Volta starts, inside the package's own folder. */
  target: string
  managedPackage: ManagedPackage
}

/** What a Volta shim runs outside a project; null for any other program. */
export async function voltaShim(
  agent: AgentCliUpdateAgent,
  program: string,
  realPath: string,
  env: Record<string, string>
): Promise<VoltaShim | null> {
  const windowsShim = /\.(?:cmd|exe)$/i.test(program) || /\.(?:cmd|exe)$/i.test(realPath)
  const isCmd = /\.cmd$/i.test(program) || /\.cmd$/i.test(realPath)
  const linksToVolta = /(?:^|[/\\])volta-shim(?:\.exe)?$/i.test(realPath)
  if (!linksToVolta && (!isCmd || !(await isVoltaCmdShim(realPath || program)))) {
    return null
  }
  const name = pathModuleFor(program)
    .basename(program)
    .replace(/\.(?:cmd|exe)$/i, '')
  const envPlatform: NodeJS.Platform = windowsShim ? 'win32' : process.platform
  const voltaHome = readEnvironmentVariable(env, 'VOLTA_HOME', envPlatform)?.trim() || undefined
  const localAppData =
    readEnvironmentVariable(env, 'LOCALAPPDATA', envPlatform)?.trim() || undefined
  const userProfile = readEnvironmentVariable(env, 'USERPROFILE', envPlatform)?.trim() || undefined
  const unixHome = readEnvironmentVariable(env, 'HOME', envPlatform)?.trim() || homedir()
  const defaultHomes = windowsShim
    ? [
        localAppData ? join(localAppData, 'Volta') : undefined,
        join(userProfile || homedir(), 'AppData', 'Local', 'Volta'),
        join(unixHome, '.volta')
      ]
    : [join(unixHome, '.volta')]
  // A shim sits in Volta's own bin folder; a PATH junction or user link may reach it from elsewhere.
  const rawHomes = [
    ...(voltaHome ? [voltaHome] : []),
    voltaHomeFromBinPath(program),
    voltaHomeFromBinPath(realPath),
    ...(!voltaHome ? defaultHomes : [])
  ]
  const homes = [...new Set(rawHomes.filter((home): home is string => Boolean(home)))]
  for (const home of homes) {
    const record = await readRecord(home, name)
    if (record) {
      const pkg = record.package
      const folder = join(home, 'tools', 'image', 'packages', pkg)
      // npm's tag for the user's Claude channel, so the command installs the version compared with.
      const tag =
        pkg === CLAUDE_CODE
          ? await claudeUpdateChannel(env)
          : agent === 'gajae-code'
            ? await gajaeCodeDistTag(env)
            : 'latest'
      const publicNpmPackage = PUBLIC_VOLTA_NPM_PACKAGES[agent].includes(pkg)
      return {
        target: join(
          folder,
          ...(windowsShim && record.manager === 'Npm' ? [] : ['bin']),
          windowsShim ? `${name}.cmd` : name
        ),
        managedPackage: {
          ownsCommand: true,
          candidateVersion: async (installed) => {
            if (!publicNpmPackage) {
              return null
            }
            // A package.json in the home folder, or a wrapper package, can make the shim run another CLI.
            const version = await packageVersion(folder, pkg)
            if (version && version !== installed) {
              return null
            }
            const { latestAgentCliRelease } = await import('./agent-cli-latest-release')
            return latestAgentCliRelease({ kind: 'npm', package: pkg, tag })
          },
          upgradeCommand: `volta install ${pkg}@${tag}`
        }
      }
    }
  }
  return null
}
