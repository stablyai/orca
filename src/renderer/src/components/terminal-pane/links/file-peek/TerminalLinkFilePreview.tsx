import { useEffect, useEffectEvent, useState } from 'react'
import type { FileLinkTarget } from '../files/terminal-file-link-target'
import { TerminalFilePeekBody } from './TerminalFilePeekBody'
import { loadTerminalFilePeek } from './terminal-file-peek-content'
import type { TerminalFilePeekContent } from './terminal-file-peek-content-types'

export function TerminalLinkFilePreview({
  target,
  onNoPreview
}: {
  target: FileLinkTarget
  /** Nothing can be shown, so the menu drops this section and the width it takes. */
  onNoPreview: (target: FileLinkTarget) => void
}): React.JSX.Element {
  const [result, setResult] = useState<{
    target: FileLinkTarget
    content: TerminalFilePeekContent
  } | null>(null)
  const reportNoPreview = useEffectEvent(onNoPreview)
  const content = result?.target === target ? result.content : 'loading'

  useEffect(() => {
    const controller = new AbortController()
    void loadTerminalFilePeek(target, controller.signal)
      .then((loaded) => {
        if (controller.signal.aborted) {
          return
        }
        if (loaded) {
          setResult({ target, content: loaded })
        } else {
          reportNoPreview(target)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResult({
            target,
            content: { kind: 'notice', path: target.absolutePath, reason: 'unreadable' }
          })
        }
      })
    return () => controller.abort()
  }, [target])

  return <TerminalFilePeekBody content={content} fileContext={target.fileContext} />
}
