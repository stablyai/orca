import { refuseWslHostWindowsDrivePath } from '../terminal/launch/wsl-host-windows-drive-guard'

/**
 * A WSL host's Windows-drive refusal for a project path, with its one exemption: an agents-only
 * folder the user chose explicitly. Orca runs no Git in a folder, so drvfs's Git problems never arise.
 */
export async function refuseWindowsDriveProject(
  path: string,
  request: { kind: 'git' | 'folder'; allowWindowsDrive?: boolean } = { kind: 'git' }
): Promise<void> {
  if (request.kind === 'folder' && request.allowWindowsDrive === true) {
    return
  }
  await refuseWslHostWindowsDrivePath(path)
}
