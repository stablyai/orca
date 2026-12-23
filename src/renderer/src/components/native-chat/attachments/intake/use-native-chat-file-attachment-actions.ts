import { useCallback } from 'react'

export function useNativeChatFileAttachmentActions(
  captureExternalPaths: () => (paths: string[]) => void | Promise<void>
): { pickAttachments: () => void } {
  const pickAttachments = useCallback(() => {
    const attach = captureExternalPaths()
    void window.api.shell.pickAttachments().then(attach, () => attach([]))
  }, [captureExternalPaths])

  return { pickAttachments }
}
