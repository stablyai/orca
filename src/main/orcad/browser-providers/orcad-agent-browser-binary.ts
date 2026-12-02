import { constants } from 'node:fs'
import { access, lstat, readFile } from 'node:fs/promises'
import { arch, platform } from 'node:os'
import { join } from 'node:path'
import { fileSha256 } from '../../node-runtime/file-sha256'
import {
  ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME,
  ORCAD_BROWSER_DRIVER_DIRNAME,
  agentBrowserDependencyBinaryPath,
  orcadAgentBrowserTargetName
} from '../../../shared/remote-runtime/orcad-distribution/orcad-agent-browser-name'
import { ORCAD_SERVER_TARGET_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { isNodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot,
  resolveEntryScriptDir
} from '../../worker-threads/worker-thread-entry-path'

export async function resolveOrcadAgentBrowserBinary(): Promise<string | null> {
  const layout = currentWorkerEntryLayout(__dirname)
  // Relative and Electron argv[1] are not entry scripts.
  const entryDir = resolveEntryScriptDir() ?? layout.moduleDir
  const executable = process.platform === 'win32' ? constants.F_OK : constants.X_OK
  const driverDir = join(entryDir, ORCAD_BROWSER_DRIVER_DIRNAME)
  try {
    if ((await lstat(driverDir)).isDirectory()) {
      const target = (await readFile(join(entryDir, ORCAD_SERVER_TARGET_FILENAME), 'utf8')).trim()
      if (isNodeRuntimeTarget(target)) {
        const driver = join(driverDir, orcadAgentBrowserTargetName(target))
        const receipt = join(driverDir, ORCAD_BROWSER_DRIVER_CHECKSUM_FILENAME)
        if ((await lstat(driver)).isFile() && (await lstat(receipt)).isFile()) {
          const sha256 = (await readFile(receipt, 'utf8')).trim()
          if (/^[a-f0-9]{64}$/u.test(sha256) && (await fileSha256(driver)) === sha256) {
            await access(driver, executable)
            return driver
          }
        }
      }
    }
  } catch {
    // Missing or unreadable bundled drivers do not prevent core startup.
  }

  const checkout = resolveDevCheckoutRoot(layout)
  if (!checkout) {
    return null
  }
  const libcs = platform() === 'linux' ? (['glibc', 'musl'] as const) : (['glibc'] as const)
  for (const libc of libcs) {
    const path = join(checkout, ...agentBrowserDependencyBinaryPath(platform(), arch(), libc))
    try {
      await access(path, executable)
      return path
    } catch {
      // This development checkout may carry only one libc's dependency.
    }
  }
  return null
}
