import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export function plainSshOpenFailureMessage(error: unknown): string {
  return readIpcErrorDetail(error) ?? String(error)
}
