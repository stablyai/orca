import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import { shouldPreTrustAgentWorkspace } from '#shared/agent-launch/permissions/agent-workspace-trust-decision'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { StructuredChatWorkspaceTrust } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import {
  enclosingCheckoutRoot,
  resolveClaudeGitTrustRoot
} from '../../../claude/configuration/claude-git-trust-root'
import { normalizeCodexTrustProjectPath } from '../../trust/identity/codex-trust-identity'

/** The keys to name a folder by in a `projects` table that must win over Codex's saved ones. */
export async function codexProjectTrustKeys(folder: string): Promise<string[]> {
  const real = await realpath(folder).catch(() => folder)
  // Windows Codex tries an ASCII-lowercased key first; a saved "trusted" one would win.
  const spellings =
    process.platform === 'win32'
      ? [folder, real].map((path) => path.replace(/[A-Z]/g, (letter) => letter.toLowerCase()))
      : []
  return [...new Set([folder, real, ...spellings])]
}

/** Codex also takes trust from the checkout root, and from the main checkout of a linked worktree. */
async function codexTrustsFolder(folder: string, codexHome: string): Promise<boolean> {
  try {
    const config = await readFile(join(codexHome, 'config.toml'), 'utf8')
    const { projects } = parseToml(withoutByteOrderMark(config), { integersAsBigInt: 'asNeeded' })
    if (!isPlainRecord(projects)) {
      return false
    }
    const real = await realpath(folder)
    const roots = [await enclosingCheckoutRoot(real), await resolveClaudeGitTrustRoot(real)]
    const wanted = new Set(
      [folder, real, ...roots.filter((root) => root !== null)].map(normalizeCodexTrustProjectPath)
    )
    return Object.entries(projects).some(
      ([path, project]) =>
        isPlainRecord(project) &&
        project.trust_level === 'trusted' &&
        wanted.has(normalizeCodexTrustProjectPath(path))
    )
  } catch {
    return false
  }
}

/** Codex saves trust itself when a thread starts with a writable sandbox, then runs the folder's MCP
 *  servers. With automatic trust off this thread says "untrusted" instead, unless Codex already
 *  trusts the folder. Per thread, because chats share app-servers. */
export async function codexUntrustedFolderThreadConfig(
  trust: StructuredChatWorkspaceTrust | undefined,
  location: AgentSessionExecutionLocation,
  folder: string,
  codexHome: string
): Promise<Record<string, unknown> | null> {
  if (
    !trust ||
    shouldPreTrustAgentWorkspace(
      trust.workspaceTrustSettings()?.agentWorkspaceTrustEnabled,
      trust.workspaceTrustRepoDecision(location)
    ) ||
    (await codexTrustsFolder(folder, codexHome))
  ) {
    return null
  }
  const keys = await codexProjectTrustKeys(folder)
  return { projects: Object.fromEntries(keys.map((key) => [key, { trust_level: 'untrusted' }])) }
}
