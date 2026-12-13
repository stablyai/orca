import { createInterface } from 'node:readline/promises'
import { resolve } from 'node:path'
import { reclaimWorktreeSpace } from './reclaim-worktree-space.mjs'

export function parseReclaimArguments(args) {
  const options = { apply: false, automatic: false, testsStopped: false }
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === '--apply') {
      options.apply = true
    } else if (argument === '--automatic') {
      options.automatic = true
    } else if (argument === '--tests-stopped') {
      options.testsStopped = true
    } else if (argument === '--help' || argument === '-h') {
      options.help = true
    } else if (
      argument === '--repo' ||
      argument === '--release-cache-min-age-days' ||
      argument === '--generated-min-age-days' ||
      argument === '--build-min-age-days' ||
      argument === '--exclude-worktree'
    ) {
      const value = args[++index]
      if (!value || value.startsWith('-')) {
        throw new Error(`${argument} requires a value`)
      }
      if (argument === '--repo') {
        options.repoRoot = resolve(value)
      } else if (argument === '--exclude-worktree') {
        options.excludeWorktree = resolve(value)
      } else {
        const key =
          argument === '--generated-min-age-days'
            ? 'generatedMinAgeDays'
            : argument === '--build-min-age-days'
              ? 'buildOutputMinAgeDays'
              : 'releaseCacheMinAgeDays'
        options[key] = Number(value)
        if (!Number.isFinite(options[key]) || options[key] < 0) {
          throw new Error(`${argument} requires a non-negative number`)
        }
      }
    } else {
      throw new Error(`Unknown argument: ${argument}`)
    }
  }
  return options
}

export async function runReclaimCommand(
  args,
  { input = process.stdin, output = process.stdout, reclaim = reclaimWorktreeSpace } = {}
) {
  const options = parseReclaimArguments(args)
  if (options.help) {
    output.write(
      'Usage: pnpm reclaim-space [--apply] [--repo DIRECTORY] [--tests-stopped] [--release-cache-min-age-days 30] [--generated-min-age-days 30] [--build-min-age-days 7]\n'
    )
    output.write(
      'Shares Electron installs and removes idle dev bundles, Vite caches, typecheck caches, and Vitest module caches unused for 7 days across local Git worktrees.\n'
    )
    output.write('Without --apply, previews cleanup and offers [y/N] in an interactive terminal.\n')
    output.write(
      'Old historical test caches are removed from worktrees idle for 7 days. Add --tests-stopped to include active worktrees after stopping cross-version tests.\n'
    )
    output.write(
      'Cleanup includes old ignored dependencies and build output in sibling worktrees, including during automatic dev cleanup. Shared pnpm stores are retained.\n'
    )
    return
  }
  if (!options.automatic) {
    output.write(
      'Cleanup includes old dependency installs and build output in sibling worktrees. Shared pnpm stores are retained.\n'
    )
  }
  await reclaim(options)
  if (options.apply || options.automatic || !input.isTTY || !output.isTTY) {
    return
  }

  const prompt = createInterface({ input, output })
  try {
    const answer = await prompt.question('Apply this cleanup? [y/N] ')
    if (/^y(?:es)?$/i.test(answer.trim())) {
      await reclaim({ ...options, apply: true })
    }
  } finally {
    prompt.close()
  }
}
