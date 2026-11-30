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
  const trimmed = candidate.trim()
  if (trimmed.length === 0 || !isAbsolute(trimmed)) {
    return undefined
  }
  try {
    return statSync(trimmed).isDirectory() ? trimmed : undefined
  } catch {
    return undefined
  }
}
