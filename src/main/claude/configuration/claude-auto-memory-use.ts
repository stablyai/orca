import { readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { claudeProjectBuckets } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { resolveClaudeGitTrustRoot } from './claude-git-trust-root'
import { claudeManagedSettingsFile } from './claude-managed-settings-file'

async function choosesAutoMemory(settingsFile: string): Promise<boolean> {
  try {
    const settings = parseJsonWithoutByteOrderMark(await readFile(settingsFile, 'utf8'))
    return (
      isPlainRecord(settings) &&
      (settings.autoMemoryEnabled === true ||
        (typeof settings.autoMemoryDirectory === 'string' &&
          settings.autoMemoryDirectory.trim() !== ''))
    )
  } catch {
    return false
  }
}

async function holdsNotes(memoryDir: string): Promise<boolean> {
  try {
    return (await readdir(memoryDir)).some((name) => name.endsWith('.md'))
  } catch {
    return false
  }
}

async function subagentHoldsNotes(agentsDir: string): Promise<boolean> {
  const agents = await readdir(agentsDir).catch(() => [])
  return (await Promise.all(agents.map((agent) => holdsNotes(join(agentsDir, agent))))).includes(
    true
  )
}

/** Whether Claude's settings choose its auto memory for chats in `cwd`, or it or a subagent already saved notes there. */
export async function claudeAutoMemoryInUse(configDir: string, cwd: string): Promise<boolean> {
  // Claude keys project memory and local settings to the main checkout.
  const projectRoot =
    (await resolveClaudeGitTrustRoot(cwd)) ?? (await realpath(cwd).catch(() => cwd))
  const projectDirs = [...new Set([join(cwd, '.claude'), join(projectRoot, '.claude')])]
  const settingsFiles = new Set([
    claudeManagedSettingsFile(),
    ...[configDir, ...projectDirs].flatMap((dir) => [
      join(dir, 'settings.json'),
      join(dir, 'settings.local.json')
    ])
  ])
  if ((await Promise.all([...settingsFiles].map(choosesAutoMemory))).includes(true)) {
    return true
  }
  const subagentMemoryDirs = [
    join(configDir, 'agent-memory'),
    ...projectDirs.flatMap((dir) => [join(dir, 'agent-memory'), join(dir, 'agent-memory-local')])
  ]
  const inUse = await Promise.all([
    ...[...claudeProjectBuckets(projectRoot)].map((bucket) =>
      holdsNotes(join(configDir, 'projects', bucket, 'memory'))
    ),
    ...subagentMemoryDirs.map(subagentHoldsNotes)
  ])
  return inUse.includes(true)
}
