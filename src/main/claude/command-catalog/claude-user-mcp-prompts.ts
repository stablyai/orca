import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { withoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { record } from '../../mcp-skills/mcp-skill-entries'
import { toClaudeTrustKey } from '../configuration/claude-folder-trust-file'
import { resolveClaudeGlobalConfigFileAsync } from '../configuration/claude-folder-trust-file-async'

async function readConfig(path: string) {
  try {
    return record(JSON.parse(withoutByteOrderMark(await readFile(path, 'utf8'))))
  } catch (error) {
    if (record(error)?.code === 'ENOENT') {
      return {}
    }
    return null
  }
}

// Only Claude's user scope. Folder entries can shadow a name, never supply a probe target.
export async function claudeUserPromptServers(cwd: string, env: NodeJS.ProcessEnv) {
  const style = process.platform === 'win32' ? 'win32' : 'posix'
  const path = await resolveClaudeGlobalConfigFileAsync({ env, homeDir: homedir(), style, cwd })
  const config = await readConfig(path)
  const servers = record(config?.mcpServers)
  if (!servers) {
    return {}
  }
  const project = await readConfig(join(cwd, '.mcp.json'))
  if (!project) {
    return {}
  }
  const folder = record(record(config?.projects)?.[toClaudeTrustKey(cwd, style)])
  const excluded = new Set([
    ...Object.keys(record(project.mcpServers) ?? {}),
    ...Object.keys(record(folder?.mcpServers) ?? {}),
    ...(Array.isArray(folder?.disabledMcpServers) ? folder.disabledMcpServers : [])
  ])
  return Object.fromEntries(
    Object.entries(servers).flatMap(([name, value]) => {
      const server = record(value)
      if (
        excluded.has(name) ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name) ||
        server?.type !== 'http' ||
        server.disabled ||
        server.headersHelper ||
        server.headers ||
        typeof server.url !== 'string' ||
        server.url.includes('${') ||
        !URL.canParse(server.url) ||
        !/^https?:\/\//i.test(server.url)
      ) {
        return []
      }
      // Claude owns the OAuth session. Never forward a command or a headers helper.
      return [[name, { type: 'http', url: server.url }]]
    })
  )
}
