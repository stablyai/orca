import type { TuiAgent } from '../catalog/tui-agent'

/** A bare switch, or an option and the value that makes it full access. */
export type FullAccessForm = readonly [flag: string, value?: string]

const CLAUDE_FORMS: readonly FullAccessForm[] = [
  ['--dangerously-skip-permissions'],
  ['--allow-dangerously-skip-permissions'],
  ['--permission-mode', 'bypassPermissions']
]

// Compared with folded words, see foldQoderWord.
const QODER_FORMS: readonly FullAccessForm[] = [
  ['--dangerously-skip-permissions'],
  ['--allow-dangerously-skip-permissions'],
  ['--yolo'],
  ['--permission-mode', 'bypasspermissions'],
  ['--permission-mode', 'yolo']
]

/** Qoder ignores case in `--yolo`, and case and punctuation in a permission mode. */
export function foldQoderWord(word: string): string {
  const [, flag = '', value = ''] = /^(--[^=]*=?)?(.*)$/s.exec(word) ?? []
  return flag.toLowerCase() + value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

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
  qoder: QODER_FORMS,
  'qoder-cn': QODER_FORMS,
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
  doubao: [['--dangerously-bypass-approvals-and-sandbox']],
  devin: [['--permission-mode', 'dangerous']],
  kiro: [['-a']],
  crush: [['-y']],
  'mistral-vibe': [['--yolo'], ['--auto-approve'], ['--approval-policy', 'auto-approve']]
}
