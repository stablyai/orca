import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  type ClaudeTrustConfigTarget,
  isPlainObject,
  readConfigAt,
  resolveConfigTarget,
  toClaudeTrustKey
} from './claude-folder-trust-file'

/** Every key Claude files this folder under: its resolved and realpath forms, in Claude's path style. */
async function claudeWorkspaceTrustKeys(
  target: ClaudeTrustConfigTarget,
  workspacePath: string
): Promise<string[]> {
  const forms = [resolve(workspacePath)]
  try {
    forms.push(await realpath(workspacePath))
  } catch {
    // The resolved form alone still matches an unsymlinked path.
  }
  const toClaudePath = target.toClaudePath ?? ((hostPath: string) => hostPath)
  const keys = new Set<string>()
  for (const form of forms) {
    const claudePath = toClaudePath(form)
    if (claudePath) {
      keys.add(toClaudeTrustKey(claudePath, target.keyStyle))
    }
  }
  return [...keys]
}

/** Whether Claude's config already accepts the trust dialog for this folder under any of its keys. */
export async function isClaudeWorkspaceTrusted(
  target: ClaudeTrustConfigTarget,
  workspacePath: string
): Promise<boolean> {
  const probed = await readConfigAt(await resolveConfigTarget(target.configFile))
  if (typeof probed === 'string') {
    return false
  }
  const projects = probed.config.projects
  if (!isPlainObject(projects)) {
    return false
  }
  const keys = await claudeWorkspaceTrustKeys(target, workspacePath)
  return keys.some((key) => {
    const entry = projects[key]
    return isPlainObject(entry) && entry.hasTrustDialogAccepted === true
  })
}
