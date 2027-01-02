import path from 'node:path'

// Copy both surfaces render; each resolves it in its own catalog through an injected translator.
const USAGE_STATUS_COPY_ROOT = path.join('src', 'shared', 'agent-usage', 'status-copy')
const CLI_LOGIN_LABEL = path.join('src', 'shared', 'agent-accounts', 'cli-login-label.ts')
const QUEUE_BATCH_COPY = path.join(
  'src',
  'shared',
  'agent-session',
  'requests',
  'agent-session-queued-message-wire.ts'
)
const HOST_ACCOUNT_SIGN_IN_FAILURE_COPY = path.join(
  'src',
  'shared',
  'agent-accounts',
  'host-account-sign-in-failure-copy.ts'
)
const GOOGLE_HOST_COPY = path.join('src', 'shared', 'google', 'google-host-copy-text.ts')
const TOOL_INPUT_HOST_COPY = path.join('src', 'shared', 'host-copy', 'tool-input-host-copy.ts')
const REPORTED_SKILL_COPY = path.join(
  'src',
  'shared',
  'native-chat',
  'input',
  'composer',
  'native-chat-reported-skill.ts'
)
const ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS_COPY = path.join(
  'src',
  'shared',
  'native-chat',
  'input',
  'commands',
  'antigravity-slash-command-descriptions.ts'
)
const BOT_WISH_COPY = path.join('src', 'shared', 'bots', 'wishes', 'bot-wish-card.ts')
const NATIVE_CHAT_SHARED_FORMATTERS = [
  path.join('src', 'shared', 'bots', 'soul-memory', 'bot-memory-updated-note.ts'),
  path.join('src', 'shared', 'native-chat', 'transcript', 'turns', 'native-chat-duration.ts'),
  path.join(
    'src',
    'shared',
    'native-chat',
    'transcript',
    'subagents',
    'native-chat-subagent-entry-detail.ts'
  ),
  path.join(
    'src',
    'shared',
    'agent-session',
    'options',
    'catalog-providers',
    'agent-session-option-catalog-claude-codex.ts'
  ),
  path.join(
    'src',
    'shared',
    'agent-session',
    'options',
    'catalog-providers',
    'agent-session-option-catalog-grok.ts'
  )
]

// Share bot's page titles and safety-check words.
const BOT_SHARE_COPY = [
  'bot-share-flag-copy.ts',
  'bot-share-pages.ts',
  'bot-share-review-pages.ts'
].map((name) => path.join('src', 'shared', 'bots', 'sharing', name))

const BOT_RESULTS_LIST = path.join('src', 'shared', 'automations', 'bot-results-choices.ts')

// Desktop and mobile ship separate catalogs under one contract: same call shape, key rules and gates.
export const LOCALIZATION_SURFACES = {
  desktop: {
    localesDir: path.join('src', 'renderer', 'src', 'i18n', 'locales'),
    sourceRoots: [
      path.join('src', 'renderer', 'src'),
      path.join('src', 'main'),
      // Shared copy the desktop draws (the phone draws it too).
      path.join('src', 'shared', 'remote-runtime', 'wsl-hosts', 'wsl-host-failure-copy.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-note-lines.ts'),
      path.join('src', 'shared', 'bots', 'create', 'bot-setup-status.ts'),
      path.join('src', 'shared', 'bots', 'core', 'bot-failure-copy.ts'),
      path.join('src', 'shared', 'bots', 'core', 'bot-usage-limit-stop.ts'),
      path.join('src', 'shared', 'bots', 'groups', 'bot-group-limit-line.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-comment-wait.ts'),
      path.join('src', 'shared', 'orchestration', 'fleet-dashboard', 'fleet-host-metrics.ts'),
      path.join('src', 'shared', 'workspace-disk-space', 'space-reclaim-labels.ts'),
      path.join('src', 'shared', 'connectors', 'connector-message-asker-view.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-status-name.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-edit-lines.ts'),
      BOT_WISH_COPY,
      path.join('src', 'shared', 'bots', 'settings', 'bot-settings-row-lines.ts'),
      path.join('src', 'shared', 'bots', 'create', 'bot-template-text.ts'),
      path.join('src', 'shared', 'bots', 'connectors', 'bot-app-lines.ts'),
      path.join('src', 'shared', 'bots', 'tools', 'bot-tool-draft.ts'),
      path.join('src', 'shared', 'bot-tools.ts'),
      path.join('src', 'shared', 'bot-tool-sign-in.ts'),
      path.join('src', 'shared', 'plugins', 'plugin-display-text.ts'),
      path.join('src', 'shared', 'agent-session', 'journal', 'agent-journal-typed-by.ts'),
      path.join('src', 'shared', 'agent-session', 'chat-deletion', 'orca-chat-delete.ts'),
      path.join('src', 'shared', 'bots', 'deletion', 'bot-delete-copy.ts'),
      path.join(
        'src',
        'shared',
        'agent-session',
        'lifecycle',
        'accounts',
        'agent-session-usage-account-label.ts'
      ),
      path.join('src', 'shared', 'text', 'prompt-hidden-characters.ts'),
      REPORTED_SKILL_COPY,
      ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS_COPY,
      path.join(
        'src',
        'shared',
        'native-chat',
        'transcript',
        'bot-chat',
        'native-chat-bot-update-line.ts'
      ),
      USAGE_STATUS_COPY_ROOT,
      CLI_LOGIN_LABEL,
      QUEUE_BATCH_COPY,
      HOST_ACCOUNT_SIGN_IN_FAILURE_COPY,
      GOOGLE_HOST_COPY,
      TOOL_INPUT_HOST_COPY,
      BOT_RESULTS_LIST,
      ...BOT_SHARE_COPY,
      ...NATIVE_CHAT_SHARED_FORMATTERS,
      path.join('src', 'shared', 'source-control', 'review-comments', 'pr-comment-time.ts'),
      path.join('src', 'shared', 'github', 'comments', 'hidden-comment-label.ts'),
      path.join('src', 'shared', 'remote-runtime', 'relay', 'relayed-wsl-hosts.ts'),
      path.join('src', 'shared', 'agent-usage', 'rate-limits', 'cursor-usage-buckets.ts'),
      path.join('src', 'shared', 'native-chat', 'tools', 'native-chat-tool-identity.ts'),
      path.join(
        'src',
        'shared',
        'agent-session',
        'view',
        'agent-session-thread-goal-presentation.ts'
      )
    ],
    runtimeRequiredPath: path.join('src', 'renderer', 'src', 'i18n', 'en-runtime-required.json'),
    // Keys built at runtime whose every call passes the source's own English (pinned equal to
    // en.json by bot-template-text.test.ts and native-chat-slash-command-descriptions.test.ts);
    // omit from boot JSON.
    sourceDefaultedKeys: [
      /^bots\.templates\.(?!category\.)[^.]+\./,
      /^bots\.templateSkills\.lines\./,
      /^components\.native-chat\.slashCommandDescriptions\.(?:omp|opencode)[A-Z]/,
      /^components\.native-chat\.builtinSkillDescriptions\./
    ],
    // Desktop runtimes load built-in catalogs as-is; plural forms CLDR adds beyond `_other` are committed.
    fillsPluralForms: true,
    syncCatalogCommand: 'pnpm run sync:localization-catalog',
    syncRuntimeCatalogCommand: 'pnpm run sync:localization-runtime-catalog'
  },
  mobile: {
    localesDir: path.join('mobile', 'src', 'i18n', 'locales'),
    sourceRoots: [
      path.join('mobile', 'app'),
      path.join('mobile', 'src'),
      path.join('mobile', 'web-entry'),
      // Shared copy helpers the phone draws, so its catalog keeps their plural families.
      path.join('src', 'shared', 'bots', 'chat-tree', 'bot-chat-tree.ts'),
      path.join('src', 'shared', 'bots', 'sidebar', 'bot-sidebar-tree.ts'),
      path.join('src', 'shared', 'bots', 'chat-tree', 'bot-chat-tree-view.ts'),
      path.join('src', 'shared', 'bots', 'sidebar', 'bot-row-line.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-comment-wait.ts'),
      path.join('src', 'shared', 'bots', 'core', 'bot-usage-limit-stop.ts'),
      path.join('src', 'shared', 'bots', 'groups', 'bot-group-limit-line.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-note-lines.ts'),
      path.join('src', 'shared', 'bots', 'create', 'bot-setup-status.ts'),
      path.join('src', 'shared', 'bots', 'core', 'bot-failure-copy.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-status-name.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-edit-lines.ts'),
      BOT_WISH_COPY,
      path.join('src', 'shared', 'github', 'comments', 'hidden-comment-label.ts'),
      path.join('src', 'shared', 'automations', 'automation-wait-label.ts'),
      path.join('src', 'shared', 'automations', 'item-wait-copy.ts'),
      path.join('src', 'shared', 'bots', 'settings', 'bot-settings-row-lines.ts'),
      path.join('src', 'shared', 'bots', 'create', 'bot-template-text.ts'),
      path.join('src', 'shared', 'bots', 'groups', 'bot-group-remote-ask-lines.ts'),
      path.join('src', 'shared', 'orchestration', 'fleet-dashboard', 'fleet-queued-move.ts'),
      path.join('src', 'shared', 'orchestration', 'fleet-dashboard', 'fleet-dashboard-text.ts'),
      path.join('src', 'shared', 'orchestration', 'fleet-dashboard', 'fleet-history-summary.ts'),
      path.join('src', 'shared', 'orchestration', 'fleet-dashboard', 'fleet-host-metrics.ts'),
      path.join('src', 'shared', 'workspace-disk-space', 'space-reclaim-labels.ts'),
      path.join('src', 'shared', 'bots', 'groups', 'bot-group-mentions.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-actor-name.ts'),
      path.join('src', 'shared', 'bots', 'items', 'bot-item-snooze.ts'),
      path.join('src', 'shared', 'bots', 'soul-memory', 'bot-memory-history-copy.ts'),
      path.join('src', 'shared', 'connectors', 'slack-mirror-state.ts'),
      path.join('src', 'shared', 'connectors', 'slack-mirror-post-line.ts'),
      path.join('src', 'shared', 'bots', 'connectors', 'bot-app-lines.ts'),
      path.join('src', 'shared', 'bots', 'tools', 'bot-tool-draft.ts'),
      path.join('src', 'shared', 'bot-tools.ts'),
      path.join('src', 'shared', 'bot-tool-sign-in.ts'),
      path.join('src', 'shared', 'connectors', 'connector-message-asker-view.ts'),
      path.join('src', 'shared', 'agent-session', 'journal', 'agent-journal-typed-by.ts'),
      path.join('src', 'shared', 'agent-session', 'chat-deletion', 'orca-chat-delete.ts'),
      path.join('src', 'shared', 'bots', 'deletion', 'bot-delete-copy.ts'),
      path.join(
        'src',
        'shared',
        'agent-session',
        'lifecycle',
        'accounts',
        'agent-session-usage-account-label.ts'
      ),
      path.join('src', 'shared', 'text', 'prompt-hidden-characters.ts'),
      REPORTED_SKILL_COPY,
      ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS_COPY,
      path.join(
        'src',
        'shared',
        'native-chat',
        'transcript',
        'bot-chat',
        'native-chat-bot-update-line.ts'
      ),
      USAGE_STATUS_COPY_ROOT,
      CLI_LOGIN_LABEL,
      QUEUE_BATCH_COPY,
      HOST_ACCOUNT_SIGN_IN_FAILURE_COPY,
      GOOGLE_HOST_COPY,
      TOOL_INPUT_HOST_COPY,
      BOT_RESULTS_LIST,
      ...BOT_SHARE_COPY,
      ...NATIVE_CHAT_SHARED_FORMATTERS
    ],
    runtimeRequiredPath: path.join('mobile', 'src', 'i18n', 'en-runtime-required.json'),
    // Keys built at runtime whose every call passes the source's own English, which
    // bot-template-text.test.ts holds equal to en.json; shipping them again only adds boot bytes.
    sourceDefaultedKeys: [
      /^bots\.templates\.(?!category\.)[^.]+\./,
      /^bots\.templateSkills\.lines\./
    ],
    syncCatalogCommand: 'pnpm run sync:mobile-localization',
    syncRuntimeCatalogCommand: 'pnpm run sync:mobile-localization'
  }
}

export function readLocalizationSurface(argv) {
  const index = argv.indexOf('--surface')
  const name = index === -1 ? 'desktop' : argv[index + 1]
  const surface = Object.hasOwn(LOCALIZATION_SURFACES, name) ? LOCALIZATION_SURFACES[name] : null
  if (!surface) {
    throw new Error(`Unknown localization surface: ${String(name)}`)
  }
  return surface
}
