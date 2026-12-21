import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isBunStandaloneRuntime } from '../../shared/runtime/bun-compiled-executable'
import {
  installSiblingDir,
  installSiblingRequire
} from '../../shared/runtime/install-sibling-require'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../worker-threads/worker-thread-entry-path'

/** Resolves the trusted native `journal-file-lock` helper binary without searching PATH or cwd. */
export async function nativeFileLockBinaryPath(): Promise<string> {
  const name = process.platform === 'win32' ? 'journal-file-lock.exe' : 'journal-file-lock'
  const siblingCandidate = join(installSiblingDir(__dirname), 'bin', name)
  if (isBunStandaloneRuntime()) {
    try {
      await access(siblingCandidate)
      return siblingCandidate
    } catch {
      return join(dirname(process.execPath), 'bin', name)
    }
  }
  const layout = currentWorkerEntryLayout(__dirname)
  if (layout.isPackaged && layout.resourcesPath) {
    return join(layout.resourcesPath, 'bin', name)
  }
  try {
    await access(siblingCandidate)
    return siblingCandidate
  } catch {
    // Fall through to node-pty build output or dev checkout.
  }
  const require = installSiblingRequire(__filename)
  const staged = join(dirname(require.resolve('node-pty/package.json')), 'build', 'Release', name)
  try {
    await access(staged)
    return staged
  } catch {
    // Never resolve relative to process.cwd(): a cloned repo could plant native/journal-file-lock/.build there.
    const checkoutRoot = resolveDevCheckoutRoot(layout)
    return checkoutRoot ? join(checkoutRoot, 'native/journal-file-lock/.build', name) : staged
  }
}
