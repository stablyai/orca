/** Keep desktop --serve and orcad readiness stdout consistent. */
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

export async function renderServePairingQr(pairingUrl: string): Promise<string | null> {
  try {
    // Defer QR module loading until pairing is actually used.
    const { createQrMatrix, renderQrTerminalSmall } = await import('#shared/qr/qr')
    return renderQrTerminalSmall(createQrMatrix(pairingUrl, 'M'))
  } catch {
    return null
  }
}

/** The recipe line names this root, so it must be a real absolute directory. */
export function assertServeProjectRoot(projectRoot: string): string {
  if (!isAbsolute(projectRoot)) {
    throw new Error(`--serve-project-root must be absolute: ${projectRoot}`)
  }
  if (!statSync(projectRoot).isDirectory()) {
    throw new Error(`--serve-project-root must be a directory: ${projectRoot}`)
  }
  return projectRoot
}
