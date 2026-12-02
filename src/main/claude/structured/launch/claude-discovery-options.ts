// What decides which commands and skills Claude loads. A chat's launch and its resting `/` probe
// both take these, so the menu at rest lists what the chat would load.
import type { NativeChatSkillRoot } from '../../../native-chat/native-chat-skill-roots'
import { claudeStructuredLaunchArgs } from './claude-structured-launch-args'

export const CLAUDE_DEFAULT_SETTING_SOURCES = ['user', 'project', 'local'] as const
export const CLAUDE_PROVIDER_ISOLATED_SETTING_SOURCES = ['user'] as const

export const CLAUDE_PROVIDER_ISOLATED_BLOCKED_FLAGS: ReadonlySet<string> = new Set([
  'settings',
  'mcp-config',
  'setting-sources',
  'model',
  'fallback-model'
])

const CLAUDE_PROVIDER_BLOCKED_SHORT_FLAGS: Readonly<Record<string, string>> = {
  '-m': 'model'
}

/** Filters provider-isolation-violating flags (and their values) from raw CLI prefixArgs. */
export function filterProviderIsolatedClaudeArgs(args: readonly string[]): string[] {
  const filtered: string[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '--') {
      filtered.push(...args.slice(index))
      break
    }
    const separator = arg.indexOf('=')
    const rawFlag = separator === -1 ? arg : arg.slice(0, separator)
    const flag = rawFlag.startsWith('--')
      ? rawFlag.slice(2)
      : CLAUDE_PROVIDER_BLOCKED_SHORT_FLAGS[rawFlag]
    if (flag && CLAUDE_PROVIDER_ISOLATED_BLOCKED_FLAGS.has(flag)) {
      if (separator === -1) {
        while (args[index + 1] !== undefined && !args[index + 1]!.startsWith('-')) {
          index++
        }
      }
      continue
    }
    filtered.push(arg)
  }
  return filtered
}

/** Shaped as the SDK takes them; a launch's own `extraArgs` go on top of the configured ones. */
export type ClaudeDiscoveryOptions = {
  additionalDirectories: string[]
  /** Only the visuals plugin; absent when it doesn't load, as the SDK's default. */
  plugins?: { type: 'local'; path: string }[]
  settingSources: (typeof CLAUDE_DEFAULT_SETTING_SOURCES)[number][]
  extraArgs: Record<string, string | null>
}

export function claudeDiscoveryOptions(input: {
  /** The user's saved Arguments for Claude. */
  configuredArgs: readonly string[]
  attachmentDirectory?: string
  /** Visuals, when on: the bundled plugin (null when the CLI takes no plugin folders), and the
   *  chat's own scratch folder, for its launch only, which holds the chat's output, not skills. */
  visuals?: { pluginDir: string | null; scratchDirectory?: string } | null
  linkedRoot?: NativeChatSkillRoot | null
  /** Overrides settingSources (e.g. ['user'] in isolated Bot provider mode to block project/local settings). */
  settingSources?: readonly (typeof CLAUDE_DEFAULT_SETTING_SOURCES)[number][]
  /** Drops --settings from configured user args so external settings files cannot override provider credentials. */
  stripSettingsArg?: boolean
  /** Drops --mcp-config and --model from configured user args in isolated Bot provider mode. */
  isolateProviderArgs?: boolean
}): ClaudeDiscoveryOptions {
  const configured = claudeStructuredLaunchArgs(input.configuredArgs)
  const blockedFlags = new Set<string>()
  if (input.stripSettingsArg) {
    blockedFlags.add('settings')
  }
  if (input.isolateProviderArgs) {
    for (const flag of CLAUDE_PROVIDER_ISOLATED_BLOCKED_FLAGS) {
      blockedFlags.add(flag)
    }
  }
  const extraArgs =
    blockedFlags.size > 0
      ? Object.fromEntries(
          Object.entries(configured.extraArgs).filter(([flag]) => !blockedFlags.has(flag))
        )
      : configured.extraArgs
  return {
    additionalDirectories: [
      ...configured.additionalDirectories,
      ...(input.attachmentDirectory ? [input.attachmentDirectory] : []),
      ...(input.visuals?.scratchDirectory ? [input.visuals.scratchDirectory] : []),
      // The bot's skill-only folder, even empty: Claude loads its .claude/skills links and picks up
      // later ones (checked on 2.1.319), and it holds no project settings, plugins or commands.
      ...(input.linkedRoot ? [input.linkedRoot.pluginDir] : [])
    ],
    ...(input.visuals?.pluginDir
      ? { plugins: [{ type: 'local' as const, path: input.visuals.pluginDir }] }
      : {}),
    settingSources: [...(input.settingSources ?? CLAUDE_DEFAULT_SETTING_SOURCES)],
    extraArgs
  }
}

/** The same options as Claude CLI flags, for a probe that runs the CLI directly. */
export function claudeDiscoveryArgs(options: ClaudeDiscoveryOptions): string[] {
  return [
    ...Object.entries(options.extraArgs).flatMap(([flag, value]) =>
      value === null ? [`--${flag}`] : [`--${flag}`, value]
    ),
    ...options.additionalDirectories.flatMap((directory) => ['--add-dir', directory]),
    ...(options.plugins ?? []).flatMap((plugin) => ['--plugin-dir', plugin.path]),
    `--setting-sources=${options.settingSources.join(',')}`
  ]
}
