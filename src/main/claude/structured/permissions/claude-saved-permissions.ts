import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { MAX_JOURNAL_PROMPT_OPTION_BYTES } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'

/** The settings files Claude writes a suggestion to; any other destination ends with the session.
 *  User settings are not named by path: a launch with its own CLAUDE_CONFIG_DIR keeps them there. */
const SAVED_DESTINATION_FILES: Partial<Record<PermissionUpdate['destination'], string>> = {
  localSettings: '.claude/settings.local.json',
  projectSettings: '.claude/settings.json',
  userSettings: 'your Claude user settings'
}

function savedFile(suggestion: PermissionUpdate): string | undefined {
  return SAVED_DESTINATION_FILES[suggestion.destination]
}

function describeSuggestion(suggestion: PermissionUpdate): string {
  switch (suggestion.type) {
    case 'addRules':
    case 'replaceRules':
    case 'removeRules': {
      const rules = suggestion.rules.map((rule) =>
        rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName
      )
      const verb = suggestion.type === 'removeRules' ? 'remove ' : ''
      return `${verb}${suggestion.behavior} ${rules.join(', ')}`
    }
    case 'addDirectories':
      return `access to ${suggestion.directories.join(', ')}`
    case 'removeDirectories':
      return `remove access to ${suggestion.directories.join(', ')}`
    case 'setMode':
      return `${suggestion.mode} mode`
  }
}

/** What "Always allow" saves, file by file, then what it changes for this session only (the reply
 *  sends every suggestion). Null when Claude suggested nothing that outlives the session, or when
 *  the text would be cut on the card, so the card offers no such choice. */
export function claudeSavedPermissionSummary(
  suggestions: readonly PermissionUpdate[]
): string | null {
  const byFile = new Map<string, string[]>()
  const sessionOnly: string[] = []
  for (const suggestion of suggestions) {
    const file = savedFile(suggestion)
    if (file) {
      byFile.set(file, [...(byFile.get(file) ?? []), describeSuggestion(suggestion)])
    } else {
      sessionOnly.push(describeSuggestion(suggestion))
    }
  }
  if (byFile.size === 0) {
    return null
  }
  const lines = [...byFile].map(([file, changes]) => `Saves ${changes.join('; ')} to ${file}`)
  if (sessionOnly.length > 0) {
    lines.push(`Also for this session: ${sessionOnly.join('; ')}`)
  }
  const summary = lines.join('\n')
  return Buffer.byteLength(summary, 'utf8') <= MAX_JOURNAL_PROMPT_OPTION_BYTES ? summary : null
}
