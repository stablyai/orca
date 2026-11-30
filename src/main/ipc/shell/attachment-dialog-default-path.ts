import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

/**
 * The folder an attachment picker opens in: the composer's workspace, when the caller knows one and it
 * is a local directory. An unknown or vanished path reads as "no preference" so the picker still opens,
 * rather than failing the dialog.
 */
export function attachmentDialogDefaultPath(candidate: unknown): string | undefined {
  if (typeof candidate !== 'string') {
    return undefined
  }
  if (candidate.trim().length === 0 || !isAbsolute(candidate)) {
    return undefined
  }
  try {
    return statSync(candidate).isDirectory() ? candidate : undefined
  } catch {
    return undefined
  }
}
