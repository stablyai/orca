// Fails when a file differs from upstream by nothing but the app name.
// Usage: node config/quibo-branding/verify-upstream-text.mjs <upstream-commit> [folder…]
import { execFileSync } from 'node:child_process'

const [upstream, ...folders] = process.argv.slice(2)
if (!upstream) {
  console.error('Name the last synced upstream commit; see docs/quibo/UPSTREAM-SYNC.md.')
  process.exit(2)
}
const scope =
  folders.length > 0
    ? folders
    : ['src/cli', 'src/shared', 'src/main', 'src/renderer', 'src/preload', 'mobile']
// Existing installs hold these: they are written to disk and later matched word for word.
const KEPT = new Set([
  'src/main/amp/agent-status-plugin-source.ts: AMP_PLUGIN_MARKER',
  'src/main/hermes/hermes-managed-plugin-source.ts: HERMES_PLUGIN_MARKER',
  'src/main/codex/hooks/definitions/codex-hook-definition.ts: CODEX_MANAGED_HOOK_STATUS_MESSAGE',
  'src/main/browser/extensions/installation/browser-extension-worker-shim-injection.ts: WRAPPER_HEADER'
])
// These expect what a hook in the file they cover prints.
const HOOK_TESTS = new Set([
  'src/main/bots/tool-oauth/bot-tool-oauth.test.ts',
  'src/main/cli/command-paths/windows-user-path-registry.test.ts',
  'src/main/connector-cloud/connector-answer-cap.test.ts',
  'src/main/lark/lark-e2e.test.ts',
  'src/main/lark/lark-multi-app-prompt-replay.test.ts',
  'src/main/lark/lark-prompt-lifecycle.test.ts',
  'src/main/lark/lark-prompt-plain-words.test.ts',
  'src/main/lark/lark-reply-drainer.test.ts',
  'src/main/lark/lark-restart-resume.test.ts',
  'src/main/lark/lark-status-card-update.test.ts',
  'src/main/native-chat/agent-session-wire/structured-agent-session-replacement-catch-up.test.ts',
  'src/main/runtime/push/push-dispatcher.test.ts',
  'src/main/telegram/telegram-bridge.test.ts',
  'src/main/telegram/telegram-prompt-cards.test.ts',
  'src/main/telegram/telegram-reply-drain.test.ts',
  'src/main/updater/windows-bridge-onehop/windows-bridge-onehop.test.ts',
  'src/renderer/src/components/agent-hooks/AgentHookNotices.test.tsx',
  'src/renderer/src/components/automations/runs/automation-run-agent-codes.test.ts',
  'src/renderer/src/components/bots/bot-presentation.test.ts',
  'src/renderer/src/components/bots/discord/discord-setup-auto-attach.test.tsx',
  'src/renderer/src/components/bots/google/google-new-app-entry.test.tsx',
  'src/renderer/src/components/bots/google/set-bot-google.test.ts',
  'src/renderer/src/components/bots/items/BotItemActivityCard.test.tsx',
  'src/renderer/src/components/bots/items/bot-item-file-open.test.ts',
  'src/renderer/src/components/bots/sharing/bot-share-error-copy.test.ts',
  'src/renderer/src/components/bots/slack/SlackSetupProblem.test.tsx',
  'src/renderer/src/components/bots/team-share/BotTeamShareDialog.test.tsx',
  'src/renderer/src/components/browser-pane/workspace-doc/doc-preview-artifact-share.test.ts',
  'src/renderer/src/components/editor/document-media/BinaryFileDefaultAppButton.wsl-host.test.tsx',
  'src/renderer/src/components/integrations/source-control/GiteaServerUrlForm.test.tsx',
  'src/renderer/src/components/integrations/source-control/bitbucket-integration-card.test.tsx',
  'src/renderer/src/components/integrations/task-trackers/use-host-jira-connection.test.tsx',
  'src/renderer/src/components/native-chat/drafts/native-chat-staged-upload-refusals.test.ts',
  'src/renderer/src/components/native-chat/messages/diagnostics/NativeChatProviderDetails.host-copy.test.tsx',
  'src/renderer/src/components/new-workspace/source-search/jira-source-status-message.test.ts',
  'src/renderer/src/components/right-sidebar/file-explorer/panel/file-explorer-read-error.test.ts',
  'src/renderer/src/components/right-sidebar/source-control/branches/use-branch-picker.wsl-refusal.test.ts',
  'src/renderer/src/components/settings/accounts/providers/GrokAccountsSection.test.tsx',
  'src/renderer/src/components/settings/agents/ClaudeSubagentNavigationSetting.test.tsx',
  'src/renderer/src/components/settings/chat/ChatNamingSetting.test.tsx',
  'src/renderer/src/components/settings/general/general-settings-search-keywords.test.ts',
  'src/renderer/src/components/settings/runtime-environments/updates/RemoteServerUpdateDialog.test.tsx',
  'src/renderer/src/components/settings/terminal/themes/ServerTerminalThemeSection.test.tsx',
  'src/renderer/src/components/settings/workspace-cleanup/workspace-cleanup-apply-result.test.ts',
  'src/renderer/src/components/settings/wsl/hosts/WslHostRow.test.tsx',
  'src/renderer/src/components/sidebar/updates/SidebarUpdatePill.test.tsx',
  'src/renderer/src/components/sidebar/workspace-creation/base-ref-update/local-base-ref-suggestion-toast.test.tsx',
  'src/renderer/src/components/sidebar/worktree-list/controls/sidebar-relayed-wsl-host-metadata.test.ts',
  'src/renderer/src/components/sidebar/worktree-list/rows/FolderGroupWslBridgeOfflineIndicator.test.tsx',
  'src/renderer/src/components/sidebar/worktree-list/rows/RepoScanUnavailableIndicator.wsl-bridge-offline.test.tsx',
  'src/renderer/src/components/terminal-pane/errors/TerminalErrorToast.owner-unverified.test.tsx',
  'src/renderer/src/components/terminal-pane/errors/TerminalErrorToast.wsl-distro-missing.test.tsx',
  'src/renderer/src/components/wsl-drive-project/wsl-runtime-retired-notice.test.ts',
  'src/renderer/src/components/wsl-move/WslMoveNotFoundLine.test.tsx',
  'src/renderer/src/components/wsl-move/wsl-worktree-repair-rows.test.tsx',
  'src/renderer/src/hooks/ipc-events/bot-deep-link-ipc-bridge.test.ts',
  'src/renderer/src/lib/agent-session/launch/inventory/use-relayed-wsl-host-unavailable.test.tsx',
  'src/renderer/src/lib/agent-session/open/paired-server-open.test.ts',
  'src/renderer/src/lib/agent-session/resume/history/launch-ai-vault-session.relayed-idle.test.ts',
  'src/renderer/src/lib/agent-session/resume/history/launch-ai-vault-session.wsl-stopped.test.ts',
  'src/renderer/src/lib/browser/cookies/browser-cookie-import-toast.test.ts',
  'src/renderer/src/lib/cli/cli-user-facing-detail.test.ts',
  'src/renderer/src/lib/host-copy/host-copy-fixed-sentences.test.ts',
  'src/renderer/src/runtime/errors/ipc-error-wsl-bridge-offline.test.ts',
  'src/renderer/src/runtime/files/reads/runtime-file-default-app-open-wsl-host.test.ts',
  'src/renderer/src/runtime/hosted-terminals/creation/web-runtime-terminal-creation.relayed-idle.test.ts',
  'src/renderer/src/runtime/hosted-terminals/creation/web-runtime-terminal-creation.test.ts',
  'src/renderer/src/runtime/hosts/platform/execution-host-facts.test.ts',
  'src/renderer/src/store/slices/worktrees/teardown/remove-worktree-archive-warning.test.ts'
])
const isKept = (file, line) =>
  HOOK_TESTS.has(file) || KEPT.has(`${file}: ${/^\+(?:export )?const (\w+)/.exec(line)?.[1] ?? ''}`)
const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 })

const unbranded = (line) =>
  line
    .replace(/\b([Aa]) Quibo\b/g, '$1n Quibo')
    .replace(/Quibo/g, 'Orca')
    .replace(/\s+/g, ' ')
    .trim()

/** Lines this repo added that, with the name put back, are lines it removed. */
function nameOnlyLines(patch) {
  const lines = patch.split('\n').filter((line) => !/^(?:---|\+\+\+) /.test(line))
  const removed = new Set(lines.filter((l) => l.startsWith('-')).map((l) => unbranded(l.slice(1))))
  return lines.filter(
    (l) => l.startsWith('+') && l.includes('Quibo') && removed.has(unbranded(l.slice(1)))
  )
}

const patches = git('diff', '--no-ext-diff', '--no-renames', '-U0', upstream, '--', ...scope)
  .split(/^diff --git /m)
  .slice(1)
let added = 0
let failures = 0
const modified = Object.fromEntries(scope.map((folder) => [folder, 0]))
for (const patch of patches) {
  const file = patch.slice(0, patch.indexOf('\n')).split(' b/').pop()
  if (/^new file mode/m.test(patch)) {
    added++
    continue
  }
  modified[scope.find((folder) => file.startsWith(`${folder}/`))]++
  for (const line of nameOnlyLines(patch).filter((l) => !isKept(file, l))) {
    failures++
    console.error(`${file}: ${line.slice(1).trim()}`)
  }
}
console.log(`Differ from ${upstream}: ${JSON.stringify(modified)}, plus ${added} added here.`)
if (failures > 0) {
  console.error(`${failures} line(s) differ from upstream only by the app name; restore them.`)
  process.exit(1)
}
