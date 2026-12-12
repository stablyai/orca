import type { BuildPtyHostEnvOptions } from '../ipc/pty/host-env/types'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { mkdirSync, readlinkSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'

const pluginName = 'orca-terminal-status'
const VIBE_HOOK_ENV = 'ORCA_VIBE_TERMINAL_HOOKS'
const events = ['session_start', 'pre_agent', 'pre_tool', 'post_tool', 'post_agent', 'notification']

export function enableVibeTerminalHooks(
  env: Record<string, string>,
  options: Pick<BuildPtyHostEnvOptions, 'launchAgent' | 'isWsl' | 'disabledTuiAgents'>
): void {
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
    writeManagedScript(
      join(plugin, 'plugin.json'),
      JSON.stringify({
        $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
        name: pluginName,
        version: '1.0.0',
        extensions: { 'ai.mistral.vibe': { schemaVersion: 1 } }
      })
    )
    writeManagedScript(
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
    writeManagedScript(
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
    mkdirSync(dirname(destination), { recursive: true })
    try {
      symlinkSync(plugin, destination, 'dir')
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'EEXIST') ||
        readlinkSync(destination) !== plugin
      ) {
        return
      }
    }
    env[VIBE_HOOK_ENV] = '1'
  } catch {
    // Hooks are optional. A read-only profile or a user-owned plugin still launches normally.
  }
}
