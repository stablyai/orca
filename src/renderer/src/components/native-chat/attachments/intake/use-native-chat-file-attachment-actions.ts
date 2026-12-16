import { useCallback } from 'react'

export function useNativeChatFileAttachmentActions(
  captureExternalPaths: () => (paths: string[]) => void | Promise<void>
): { pickAttachments: () => void } {
  const pickAttachments = useCallback(() => {
    const attach = captureExternalPaths()
    void (async () => {
      let paths: string[] = []
      try {
        paths = await window.api.shell.pickAttachments()
      } finally {
        await attach(paths)
      }
    })()
  }, [captureExternalPaths])

  return { pickAttachments }
}
