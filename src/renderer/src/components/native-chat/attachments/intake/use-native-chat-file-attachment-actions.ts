import { useCallback } from 'react'

export function useNativeChatFileAttachmentActions(
  captureExternalPaths: () => (paths: string[]) => void | Promise<void>,
  /** The workspace the picker opens in; absent leaves the dialog on its own default. */
  defaultPath?: string
): { pickAttachments: () => void } {
  const pickAttachments = useCallback(() => {
    const attach = captureExternalPaths()
    void (async () => {
      await attach(await window.api.shell.pickAttachments(defaultPath ? { defaultPath } : undefined))
    })()
  }, [captureExternalPaths, defaultPath])

  return { pickAttachments }
}
