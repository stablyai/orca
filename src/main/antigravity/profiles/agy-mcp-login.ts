import assert from 'node:assert/strict'
import { readlink, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { privateEntry } from '../antigravity-private-file'

export const mcpLogin = 'mcp_oauth_tokens.json'
const exists = (error: unknown) => {
  if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
    throw error
  }
}

// agy resolves the link before locking and replacing the shared file.
export async function linkMcpLogin(home: string, dir: string, check: () => Promise<unknown>) {
  if (process.platform === 'win32') {
    return false
  }
  const parts = ['.gemini', 'antigravity-cli']
  const source = join(home, ...parts, mcpLogin)
  const dest = join(dir, mcpLogin)
  const pinFolder = () => openPinnedSubdirectory(home, parts, { create: true, rejectLinks: true })
  const pin = await pinFolder().catch((error: unknown) => {
    exists(error)
    return pinFolder()
  })
  assert(pin)
  try {
    const path = join(pin.dirPath, mcpLogin)
    await pin.assertStillContained()
    if (!(await privateEntry(path))) {
      await writeFile(path, '{}\n', { flag: 'wx', mode: 0o600 }).catch(exists)
    }
    const file = await privateEntry(path)
    assert(file?.isFile() && file.nlink === 1n, 'Unsafe Antigravity tool login.')
    await check()
    const current = await privateEntry(dest)
    if (current?.isSymbolicLink() && (await readlink(dest)) === source) {
      return false
    }
    if (current) {
      assert(current.isSymbolicLink() || current.isFile())
      await unlink(dest)
    }
    await pin.assertStillContained()
    await check()
    await symlink(source, dest, 'file').catch(exists)
    assert.equal(await readlink(dest), source)
    return true
  } finally {
    await pin.close()
  }
}
