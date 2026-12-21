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

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false
  )

/** Resolves the trusted native `journal-file-lock` helper binary without searching PATH or cwd. */
export async function nativeFileLockBinaryPath(): Promise<string> {
  const name = process.platform === 'win32' ? 'journal-file-lock.exe' : 'journal-file-lock'
  const sibling = join(installSiblingDir(__dirname), 'bin', name)
  if (isBunStandaloneRuntime()) {
    return (await exists(sibling)) ? sibling : join(dirname(process.execPath), 'bin', name)
  }
  const layout = currentWorkerEntryLayout(__dirname)
  if (layout.isPackaged && layout.resourcesPath) {
    return join(layout.resourcesPath, 'bin', name)
  }
  if (await exists(sibling)) {
    return sibling
  }
  const req = installSiblingRequire(__filename)
  const staged = join(dirname(req.resolve('node-pty/package.json')), 'build', 'Release', name)
  if (await exists(staged)) {
    return staged
  }
  const root = resolveDevCheckoutRoot(layout)
  return root ? join(root, 'native/journal-file-lock/.build', name) : staged
}
