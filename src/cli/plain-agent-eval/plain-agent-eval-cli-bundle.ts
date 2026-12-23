// Builds the stand-in `orca` of one checkout and the PATH folder the agents get.
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, type Plugin } from 'esbuild'
import { writeOwnerToolShims } from '../bot-automation-eval/bot-automation-eval-owner-tools'

/** Bundles the stand-in with one checkout's own guide, help and argument checks. */
export async function prepareArm(
  checkout: string
): Promise<{ dir: string; dispose: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-plain-eval-cli-'))
  const cli = resolve(checkout, 'src/cli')
  const arm: Plugin = {
    name: 'arm',
    setup(builder) {
      builder.onResolve({ filter: /^arm:/ }, ({ path }) => ({
        path:
          path === 'arm:cli-main'
            ? join(cli, 'cli-main.ts')
            : join(cli, 'skills/skill-guide-get.ts')
      }))
      builder.onResolve({ filter: /^\.\/dispatch\/dispatch$/ }, ({ importer }) =>
        importer === join(cli, 'cli-main.ts')
          ? { path: join(__dirname, 'plain-agent-eval-dispatch.ts') }
          : undefined
      )
    }
  }
  await build({
    entryPoints: { orca: join(__dirname, 'plain-agent-eval-orca.ts') },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    mainFields: ['module', 'main'],
    outdir: dir,
    outExtension: { '.js': '.cjs' },
    logLevel: 'error',
    external: ['electron'],
    plugins: [arm]
  })
  const bin = join(dir, 'bin')
  await mkdir(bin)
  await writeOwnerToolShims(dir)
  const absent = (name: string) => `echo "${name} is not available here." >&2\nexit 127`
  const shims: Record<string, string> = {
    orca: `exec node "${join(dir, 'orca.cjs')}" "$@"`,
    ...Object.fromEntries(
      // Each opens a window, drives a real browser or reaches a real service.
      [
        'orca-dev',
        'orca-ide',
        'open',
        'osascript',
        'gh',
        'agent-slack',
        'agent-browser',
        'terminal-browser',
        'playwright-cli',
        'playwright',
        'npx',
        'claude',
        'codex',
        'agy'
      ].map((name) => [name, absent(name)])
    )
  }
  for (const [name, body] of Object.entries(shims)) {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`)
    await chmod(join(bin, name), 0o755)
  }
  // A login shell's profile would put the real tools back in front.
  await mkdir(join(dir, 'zdot'))
  for (const file of ['.zshenv', '.zprofile', '.zshrc']) {
    await writeFile(join(dir, 'zdot', file), `export PATH="${bin}:$PATH"\n`)
  }
  return { dir, dispose: () => rm(dir, { recursive: true, force: true }) }
}
