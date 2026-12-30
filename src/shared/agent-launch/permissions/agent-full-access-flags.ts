import type { TuiAgent } from '../catalog/tui-agent'

/** A bare switch, or an option and the value that makes it full access. */
export type FullAccessForm = readonly [flag: string, value?: string]

const QODER_TRUE_VALUE = /^(?:true|yes|on|1|y)$/
function qoderMode(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}
function qoderBypassMode(value: string): boolean {
  const mode = qoderMode(value)
  return mode === 'bypasspermissions' || mode === 'yolo'
}

/** Length of a Qoder/Qoder CN full-access argument at `index`; 0 when it is not a bypass. */
export function qoderFullAccessLength(tokens: readonly string[], index: number): number {
  const token = tokens[index]!
  const lower = token.toLowerCase()
  if (lower === '--yolo' || (lower.startsWith('--yolo=') && QODER_TRUE_VALUE.test(lower.slice('--yolo='.length)))) {
    return 1
  }
  if (token === '--permission-mode') {
    const next = tokens[index + 1]
    return next !== undefined && qoderBypassMode(next) ? 2 : 0
  }
  if (token.startsWith('--permission-mode=')) {
    return qoderBypassMode(token.slice('--permission-mode='.length)) ? 1 : 0
  }
  return 0
}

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
