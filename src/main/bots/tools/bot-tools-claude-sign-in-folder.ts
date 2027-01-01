// Claude's sign-in folder for a bot's tools: its own git repo mirroring the bot's servers, where the
// CLI keeps them so they can be signed in.
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { BotToolServer } from '#shared/bot-tools'
import { canonicalJson } from '#shared/json/canonical-json'
import {
  claudeMirrorArgs,
  claudeMirrorChanges,
  claudeServerConfigs,
  claudeUnmirrorArgs,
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
  // Command tools and ones with saved values never sign in, so Claude's config never holds their keys.
  const servers = allServers.filter((server) => 'url' in server && !server.credential)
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
  // An older Orca copied command tools too: a copy goes only while it is exactly what Orca wrote.
  const copied = await claudeServerConfigs(allServers.filter((server) => !('url' in server)))
  for (const [name, entry] of Object.entries(mirror)) {
    const edited =
      Object.hasOwn(copied, name) && canonicalJson(entry) !== canonicalJson(copied[name])
    if (!edited && !servers.some((server) => server.name === name)) {
      await runBotToolsCli(cli, claudeUnmirrorArgs(name), folder)
    }
  }
  const changes = await claudeMirrorChanges(mirror, servers)
  for (const server of changes) {
    await runBotToolsCli(cli, claudeUnmirrorArgs(server.name), folder)
    const added = await runBotToolsCli(cli, await claudeMirrorArgs(server), folder)
    if (added.code !== 0) {
      throw new BotFailureError('toolClaudePrepareFailed', { name: server.name })
    }
  }
  return folder
}
