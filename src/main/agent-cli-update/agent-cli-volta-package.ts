// A CLI Volta installed: its shim runs the package Volta recorded under that name, and only
// `volta install` replaces it. The CLI's own updater changes npm's copy instead, or refuses.

import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { claudeUpdateChannel } from '../claude/managed-runtime/claude-managed-runtime'
import type { ManagedPackage } from './agent-cli-own-install'

const recordSchema = lazyZodSchema(() =>
  z.object({
    package: z.string().regex(/^(?:@[\w.-]+\/)?[\w.-]+$/),
    manager: z.enum(['Npm', 'Yarn', 'Pnpm']).default('Npm')
  })
)
const packageJsonSchema = lazyZodSchema(() => z.object({ version: z.string() }))

const CLAUDE_CODE = '@anthropic-ai/claude-code'

async function readRecord(voltaHome: string, name: string) {
  const record = join(voltaHome, 'tools', 'user', 'bins', `${name}.json`)
  try {
    return recordSchema.parse(JSON.parse(await readFile(record, 'utf8')))
  } catch {
    return null
  }
}

// The package's own file: a CLI that overwrites itself leaves Volta's record at the old version.
// npm and Yarn share this layout (no `lib` on Windows), and Volta refuses pnpm globals.
async function packageVersion(folder: string, pkg: string): Promise<string | null> {
  for (const parent of [join(folder, 'lib'), folder]) {
    const text = await readFile(join(parent, 'node_modules', pkg, 'package.json'), 'utf8').catch(
      () => null
    )
    if (text) {
      return packageJsonSchema.parse(JSON.parse(text)).version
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
  program: string,
  realPath: string,
  env: Record<string, string>
): Promise<VoltaShim | null> {
  const windowsShim = /\.(?:cmd|exe)$/i.test(program)
  const linksToVolta = /(?:^|[/\\])volta-shim(?:\.exe)?$/i.test(realPath)
  if (!linksToVolta && !/\.cmd$/i.test(program)) {
    return null
  }
  const name = basename(program).replace(/\.(?:cmd|exe)$/i, '')
  // A shim sits in Volta's own bin folder; a user's link to one may not.
  const homes = [
    dirname(dirname(program)),
    ...(linksToVolta ? [env.VOLTA_HOME, join(env.HOME ?? homedir(), '.volta')] : [])
  ]
  for (const home of homes) {
    const record = home && (await readRecord(home, name))
    if (home && record) {
      const pkg = record.package
      const folder = join(home, 'tools', 'image', 'packages', pkg)
      // npm's tag for the user's Claude channel, so the command installs the version compared with.
      const tag = pkg === CLAUDE_CODE ? await claudeUpdateChannel(env) : 'latest'
      return {
        target: join(
          folder,
          ...(windowsShim && record.manager === 'Npm' ? [] : ['bin']),
          windowsShim ? `${name}.cmd` : name
        ),
        managedPackage: {
          candidateVersion: async (installed) => {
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
