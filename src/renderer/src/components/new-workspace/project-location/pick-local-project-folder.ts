import { toast } from 'sonner'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export async function pickLocalProjectLocationFolder(
  onPicked: (path: string) => void
): Promise<void> {
  try {
    const path = await window.api.repos.pickFolder()
    if (path) {
      onPicked(path)
    }
  } catch (error) {
    toast.error(readIpcErrorDetail(error) ?? String(error))
  }
}
