import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'

/** The settings files Claude writes a suggestion to; any other destination ends with the session. */
const SAVED_DESTINATION_FILES: Partial<Record<PermissionUpdate['destination'], string>> = {
  localSettings: '.claude/settings.local.json',
  projectSettings: '.claude/settings.json',
  userSettings: '~/.claude/settings.json'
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
    default:
      return 'a permission change'
  }
}

/** What "Always allow" saves, file by file; null when Claude suggested nothing that outlives the
 *  session, so the card offers no such choice. */
export function claudeSavedPermissionSummary(
  suggestions: readonly PermissionUpdate[]
): string | null {
  const byFile = new Map<string, string[]>()
  for (const suggestion of suggestions) {
    const file = savedFile(suggestion)
    if (file) {
      byFile.set(file, [...(byFile.get(file) ?? []), describeSuggestion(suggestion)])
    }
  }
  if (byFile.size === 0) {
    return null
  }
  return [...byFile].map(([file, changes]) => `Saves ${changes.join('; ')} to ${file}`).join('\n')
}
