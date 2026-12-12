import { toast } from 'sonner'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'

type DiagnosticsRpcResult = { ok: true; value: { json: string } } | { ok: false; error: string }

/** Export a connector's diagnostics JSON and copy it through the app clipboard path (works unfocused). */
export async function copyConnectorDiagnostics(
  load: () => Promise<DiagnosticsRpcResult>,
  messages: { exportFailed: string; copied: string; copyFailed: string }
): Promise<boolean> {
  let json: string
  try {
    const res = await load()
    if (!res.ok) {
      toast.error(messages.exportFailed)
      return false
    }
    json = res.value.json
  } catch {
    toast.error(messages.exportFailed)
    return false
  }
  try {
    await window.api.ui.writeClipboardText(json)
    toast.success(messages.copied)
    return true
  } catch (error: unknown) {
    toast.error(messages.copyFailed, { description: describeClipboardWriteFailure(error) })
    return false
  }
}
