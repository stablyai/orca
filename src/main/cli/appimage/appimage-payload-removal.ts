import { rm } from '../../filesystem/asar-transparent-fs'

// A payload holds a real app.asar file; Electron's fs would treat it as a directory and break recursive rm.
export function removeExtractedAppImagePayload(targetPath: string): Promise<void> {
  return rm(targetPath, { recursive: true, force: true })
}
