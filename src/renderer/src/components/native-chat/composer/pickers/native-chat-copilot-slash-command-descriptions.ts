import type { SlashCommandDescriptionCopy } from './native-chat-slash-command-descriptions'

export const COPILOT_SLASH_COMMAND_DESCRIPTIONS: SlashCommandDescriptionCopy = {
  'add-dir': {
    'Allow file access to a directory and load its .github skills and agents as trusted configuration':
      (t) =>
        t(
          'components.native-chat.slashCommandDescriptions.copilotAddDir',
          'Allow file access to a directory and load its .github skills and agents as trusted configuration'
        )
  },
  blame: {
    'Trace code history with git blame and linked Copilot sessions': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotBlame',
        'Trace code history with git blame and linked Copilot sessions'
      )
  },
  chronicle: {
    'Session history tools and insights': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotChronicle',
        'Session history tools and insights'
      )
  },
  context: {
    'Show context window token usage for the current model, split into System Prompt, Custom Instructions, System Tools, MCP Tools, Messages, Free Space and Buffer (room reserved for the reply and compaction). Experimental mode adds usage per skill, subagent, MCP server, tool and plugin, and the largest messages.':
      (t) =>
        t(
          'components.native-chat.slashCommandDescriptions.copilotContext',
          'Show context window token usage for the current model, split into System Prompt, Custom Instructions, System Tools, MCP Tools, Messages, Free Space and Buffer (room reserved for the reply and compaction). Experimental mode adds usage per skill, subagent, MCP server, tool and plugin, and the largest messages.'
        )
  },
  cwd: {
    'Change working directory or show current directory': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotCwd',
        'Change working directory or show current directory'
      )
  },
  env: {
    'Show loaded environment details (instructions, MCP servers, skills, agents, hooks, plugins, LSPs, extensions)':
      (t) =>
        t(
          'components.native-chat.slashCommandDescriptions.copilotEnv',
          'Show loaded environment details (instructions, MCP servers, skills, agents, hooks, plugins, LSPs, extensions)'
        )
  },
  every: {
    'Schedule a recurring prompt or skill for this session': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotEvery',
        'Schedule a recurring prompt or skill for this session'
      )
  },
  after: {
    'Schedule a one-shot prompt or skill for this session': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotAfter',
        'Schedule a one-shot prompt or skill for this session'
      )
  },
  fleet: {
    'Enable fleet mode for parallel subagent execution': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotFleet',
        'Enable fleet mode for parallel subagent execution'
      )
  },
  index: {
    "Inspect and manage this worktree's shared search index": (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotIndex',
        "Inspect and manage this worktree's shared search index"
      )
  },
  init: {
    'Initialize instructions; add guidance after /init': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotInit',
        'Initialize instructions; add guidance after /init'
      )
  },
  'list-dirs': {
    'Display allowed directories and exact session path grants': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotListDirs',
        'Display allowed directories and exact session path grants'
      )
  },
  memory: {
    'Show memory status, or enable/disable memory across sessions': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotMemory',
        'Show memory status, or enable/disable memory across sessions'
      )
  },
  plugin: {
    'Manage plugins and plugin marketplaces': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotPlugin',
        'Manage plugins and plugin marketplaces'
      )
  },
  research: {
    'Run deep research investigation using GitHub search and web sources': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotResearch',
        'Run deep research investigation using GitHub search and web sources'
      )
  },
  remote: {
    'Show remote status or toggle remote control from GitHub web and mobile': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotRemote',
        'Show remote status or toggle remote control from GitHub web and mobile'
      )
  },
  'reset-allowed-tools': {
    'Reset session tool and exact-path approvals, turn off allow-all, and clear saved approvals for this location':
      (t) =>
        t(
          'components.native-chat.slashCommandDescriptions.copilotResetAllowedTools',
          'Reset session tool and exact-path approvals, turn off allow-all, and clear saved approvals for this location'
        )
  },
  review: {
    'Run code review agent to analyze changes': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotReview',
        'Run code review agent to analyze changes'
      )
  },
  'rubber-duck': {
    'Get an independent critique of your current work from the rubber duck agent': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotRubberDuck',
        'Get an independent critique of your current work from the rubber duck agent'
      )
  },
  sandbox: {
    'Manage sandbox settings and permissions. Unless policy requires sandboxing, enable/disable are saved for new sessions; add session for this session only.':
      (t) =>
        t(
          'components.native-chat.slashCommandDescriptions.copilotSandbox',
          'Manage sandbox settings and permissions. Unless policy requires sandboxing, enable/disable are saved for new sessions; add session for this session only.'
        )
  },
  'security-review': {
    'Scan uncommitted changes (staged and unstaged) for security vulnerabilities, or the branch diff when the working tree is clean.':
      (t) =>
        t(
          'components.native-chat.slashCommandDescriptions.copilotSecurityReview',
          'Scan uncommitted changes (staged and unstaged) for security vulnerabilities, or the branch diff when the working tree is clean.'
        )
  },
  session: {
    'View and manage sessions': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotSession',
        'View and manage sessions'
      )
  },
  share: {
    'Share the session via GitHub and get a shareable link': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotShare',
        'Share the session via GitHub and get a shareable link'
      )
  },
  skills: {
    'Manage skills for enhanced capabilities': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotSkills',
        'Manage skills for enhanced capabilities'
      )
  },
  subconscious: {
    'Manage Copilot Subconscious memory consolidation': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotSubconscious',
        'Manage Copilot Subconscious memory consolidation'
      )
  },
  usage: {
    'Display session usage metrics and statistics': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copilotUsage',
        'Display session usage metrics and statistics'
      )
  }
}
