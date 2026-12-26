import { toast } from 'sonner'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'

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
  return copyClipboardText({
    text: json,
    failureMessage: messages.copyFailed,
    successMessage: messages.copied
  })
}
