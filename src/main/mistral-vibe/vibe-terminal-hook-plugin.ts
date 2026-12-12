import type { BuildPtyHostEnvOptions } from '../ipc/pty/host-env/types'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { mkdir, readFile, readlink, symlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'

const pluginName = 'orca-terminal-status'
const VIBE_HOOK_ENV = 'ORCA_VIBE_TERMINAL_HOOKS'
const events = ['session_start', 'pre_agent', 'pre_tool', 'post_tool', 'post_agent', 'notification']

async function writePluginAsset(target: string, contents: string): Promise<void> {
  const existing = await readFile(target, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
  if (existing !== contents) {
    await writePluginFileAtomically(target, contents, { mode: 0o755 })
  }
}

export async function enableVibeTerminalHooks(
  env: Record<string, string>,
  options: Pick<BuildPtyHostEnvOptions, 'launchAgent' | 'isWsl' | 'disabledTuiAgents'>
): Promise<void> {
  if (
    options.launchAgent !== 'mistral-vibe' ||
    process.platform !== 'darwin' ||
    options.isWsl ||
    !isTuiAgentEnabled('mistral-vibe', options.disabledTuiAgents)
  ) {
    return
  }
  const accountHome = env.VIBE_HOME || process.env.VIBE_HOME || join(env.HOME || homedir(), '.vibe')
  if (!isAbsolute(accountHome)) {
    return
  }
  const plugin = getSharedManagedScriptPath(pluginName)
  const destination = join(accountHome, 'plugins', pluginName)
  try {
    await mkdir(join(plugin, 'ai.mistral.vibe'), { recursive: true })
    await writePluginAsset(
      join(plugin, 'plugin.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: pluginName,
        version: '1.0.0',
        extensions: { 'ai.mistral.vibe': { schemaVersion: 1 } }
      })
    )
    await writePluginAsset(
      join(plugin, 'ai.mistral.vibe', 'hooks.toml'),
      `${events
        .map((event) =>
          [
            '[[hooks]]',
            `name = "orca-${event}"`,
            `type = "${event}"`,
            'command = \'[ "$ORCA_VIBE_TERMINAL_HOOKS" = 1 ] || exit 0; exec /bin/sh "$PLUGIN_ROOT/report.sh"\''
          ].join('\n')
        )
        .join('\n\n')}\n`
    )
    await writePluginAsset(
      join(plugin, 'report.sh'),
      [
        '#!/bin/sh',
        '[ -n "$ORCA_PANE_KEY" ] && [ -n "$ORCA_AGENT_LAUNCH_TOKEN" ] || exit 0',
        ...buildPosixHookPayloadCapture(),
        ...buildPosixHookSpoolLines('mistral-vibe'),
        'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :; fi',
        'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ]; then spool_hook_event; exit 0; fi',
        ...buildPosixFormHookPostCommand({
          pathname: '/hook/mistral-vibe',
          includeLaunchToken: true,
          dataUrlencodeFields: [
            'paneKey=${ORCA_PANE_KEY}',
            'tabId=${ORCA_TAB_ID}',
            'worktreeId=${ORCA_WORKTREE_ID}',
            'env=${ORCA_AGENT_HOOK_ENV}',
            'version=${ORCA_AGENT_HOOK_VERSION}'
          ],
          suffix: ' >/dev/null 2>&1 || spool_hook_event'
        }),
        'exit 0',
        ''
      ].join('\n')
    )
    await mkdir(dirname(destination), { recursive: true })
    try {
      await symlink(plugin, destination, 'dir')
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'EEXIST') ||
        (await readlink(destination)) !== plugin
      ) {
        return
      }
    }
    env[VIBE_HOOK_ENV] = '1'
  } catch {
    // Hooks are optional. A read-only profile or a user-owned plugin still launches normally.
  }
}
