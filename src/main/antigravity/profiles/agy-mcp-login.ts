import assert from 'node:assert/strict'
import { mkdir, realpath, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { privateEntry } from '../antigravity-private-file'
import { seedSharedFile } from '../antigravity-installation-id'

export const mcpLogin = 'mcp_oauth_tokens.json'
let warned = false

// agy resolves the link before locking and replacing the shared file.
export async function linkMcpLogin(home: string, dir: string, check: () => Promise<unknown>) {
  if (process.platform === 'win32') {
    return false
  }
  try {
    const dest = join(dir, mcpLogin)
    if (await privateEntry(dest)) {
      return false
    }
    const folder = join(home, '.gemini', 'antigravity-cli')
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const file = join(folder, mcpLogin)
    await seedSharedFile(file, '{}\n')
    const source = await realpath(file)
    assert((await stat(source)).isFile())
    await check()
    await symlink(source, dest, 'file')
    return true
  } catch (error) {
    if (!warned && !(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      warned = true
      console.warn('[antigravity] Could not share tool sign-ins. Will retry on next use.')
    }
    return false
  }
}
