// Fails when a file differs from upstream by nothing but the app name.
// Usage: node config/quibo-branding/verify-upstream-text.mjs <upstream-commit> [folder…]
import { execFileSync } from 'node:child_process'

const [upstream, ...folders] = process.argv.slice(2)
if (!upstream) {
  console.error('Name the last synced upstream commit; see docs/quibo/UPSTREAM-SYNC.md.')
  process.exit(2)
}
const scope = folders.length > 0 ? folders : ['src/cli', 'src/shared', 'src/main', 'mobile']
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
  'src/main/updater/windows-bridge-onehop/windows-bridge-onehop.test.ts'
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
