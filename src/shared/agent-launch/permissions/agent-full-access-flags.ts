import type { TuiAgent } from '../catalog/tui-agent'

/** A bare switch, or an option and the value that makes it full access. */
export type FullAccessForm = readonly [flag: string, value?: string]

/** Agents whose CLI reads `--` as an ordinary argument, so options after it still apply. */
export const AGENTS_IGNORING_OPTION_TERMINATOR: ReadonlySet<TuiAgent> = new Set(['oi'])

const CLAUDE_FORMS: readonly FullAccessForm[] = [
  ['--dangerously-skip-permissions'],
  ['--allow-dangerously-skip-permissions'],
  ['--permission-mode', 'bypassPermissions']
]

// OpenCode documents --auto; the other two are its hidden aliases.
const OPENCODE_FORMS: readonly FullAccessForm[] = [
  ['--auto'],
  ['--yolo'],
  ['--dangerously-skip-permissions']
]

// Other spellings of each agent's bypass, beside the one Orca itself passes.
export const EXTRA_FULL_ACCESS_FORMS: Partial<Record<TuiAgent, readonly FullAccessForm[]>> = {
  claude: CLAUDE_FORMS,
  'claude-agent-teams': CLAUDE_FORMS,
  openclaude: [...CLAUDE_FORMS, ['--yolo'], ['--permission-mode', 'fullAccess']],
  codebuddy: CLAUDE_FORMS,
  qoder: CLAUDE_FORMS,
  'qoder-cn': CLAUDE_FORMS,
  opencode: OPENCODE_FORMS,
  opencode2: OPENCODE_FORMS,
  kilo: [['--dangerously-skip-permissions']],
  codex: [['--yolo'], ['-s', 'danger-full-access'], ['--sandbox', 'danger-full-access']],
  grok: [['--always-approve'], ['--yolo'], ['--dangerously-skip-permissions']],
  gemini: [['-y'], ['--approval-mode', 'yolo']],
  'qwen-code': [['--yolo'], ['-y']],
  antigravity: [['-dangerously-skip-permissions']],
  cursor: [['--force'], ['-f']],
  copilot: [['--allow-all'], ['--allow-all-tools'], ['--allow-all-paths'], ['--allow-all-urls']],
  devin: [['--permission-mode', 'dangerous']],
  kiro: [['-a']],
  crush: [['-y']],
  'mistral-vibe': [['--yolo'], ['--auto-approve'], ['--approval-policy', 'auto-approve']]
}
