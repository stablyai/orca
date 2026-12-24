import { open } from 'node:fs/promises'
import { win32 } from 'node:path'
import type { ExternalEditorLaunchSpec } from './external-editor-launch'

const IMAGE_SUBSYSTEM_WINDOWS_GUI = 2
// e_lfanew points past the DOS stub; real images keep it well inside this window.
const HEADER_READ_BYTES = 4096

/** True when the file is a PE image built for the Windows GUI subsystem (no console to hide). */
export async function isWindowsGuiExecutable(path: string): Promise<boolean> {
  if (!/\.exe$/i.test(path)) {
    return false
  }
  try {
    const file = await open(path, 'r')
    try {
      const head = Buffer.alloc(HEADER_READ_BYTES)
      const { bytesRead } = await file.read(head, 0, HEADER_READ_BYTES, 0)
      if (bytesRead < 0x40 || head.readUInt16LE(0) !== 0x5a4d) {
        return false
      }
      const peOffset = head.readUInt32LE(0x3c)
      // Subsystem sits at the same optional-header offset (68) for PE32 and PE32+.
      const subsystemOffset = peOffset + 24 + 68
      if (subsystemOffset + 2 > bytesRead || head.readUInt32LE(peOffset) !== 0x4550) {
        return false
      }
      return head.readUInt16LE(subsystemOffset) === IMAGE_SUBSYSTEM_WINDOWS_GUI
    } finally {
      await file.close()
    }
  } catch {
    return false
  }
}

/** windowsHide makes a GUI app's first ShowWindow use SW_HIDE, so its first window never appears. */
export async function showWindowsGuiExecutableWindow(
  launchSpec: ExternalEditorLaunchSpec,
  platform: NodeJS.Platform = process.platform
): Promise<ExternalEditorLaunchSpec> {
  if (
    platform !== 'win32' ||
    launchSpec.kind !== 'executable' ||
    !launchSpec.hideWindowsConsole ||
    // Why: plain spawn would run an unresolved bare name from Orca's current folder.
    !win32.isAbsolute(launchSpec.spawnCmd) ||
    !(await isWindowsGuiExecutable(launchSpec.spawnCmd))
  ) {
    return launchSpec
  }
  return { ...launchSpec, hideWindowsConsole: false }
}
