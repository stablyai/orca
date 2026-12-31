// Claude's sign-in folder for a bot's tools: its own git repo mirroring the bot's servers, where the
// CLI keeps them so they can be signed in.
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { BotToolServer } from '#shared/bot-tools'
import {
  claudeMirrorArgs,
  claudeMirrorChanges,
  dropClaudeMirrorServers,
  readClaudeMirror
} from './bot-tools-claude'
import { runBotToolsCli, type BotToolsCli } from './bot-tools-host'

/**
 * Claude's sign-in folder, made its own git repo so Claude keys its servers to it even under a home
 * kept in git, and mirroring the bot's servers.
 */
export async function claudeSignInFolder(
  cli: BotToolsCli,
  allServers: readonly BotToolServer[]
): Promise<string> {
  // A tool with saved values goes through the relay and never signs in, so Claude's config never holds it.
  const servers = allServers.filter((server) => !('url' in server && server.credential))
  const folder = cli.signInFolder
  await mkdir(folder, { recursive: true })
  if (!existsSync(join(folder, '.git'))) {
    const made = await runProcess({ program: 'git', args: ['init', '-q'], cwd: folder })
    if (made.code !== 0) {
      throw new BotFailureError('toolSignInFolderFailed', {
        detail: made.stderr.trim() || 'git init failed'
      })
    }
  }
  const mirror = await readClaudeMirror(cli.accountHome, folder)
  const changes = await claudeMirrorChanges(mirror, servers)
  // Changed ones go too: Claude refuses to add a name it has.
  const kept = new Set(
    servers.filter((server) => !changes.includes(server)).map(({ name }) => name)
  )
  await dropClaudeMirrorServers(cli, (name) => !kept.has(name)).catch(() => false)
  for (const server of changes) {
    const added = await runBotToolsCli(cli, await claudeMirrorArgs(server), folder)
    if (added.code !== 0) {
      throw new BotFailureError('toolClaudePrepareFailed', { name: server.name })
    }
  }
  return folder
}
