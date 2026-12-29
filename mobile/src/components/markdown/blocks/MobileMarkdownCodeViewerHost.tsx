import {
  createContext,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref
} from 'react'
import {
  MobileMarkdownCodeViewer,
  type MobileMarkdownCodeViewerContent
} from './MobileMarkdownCodeViewer'

export const MobileMarkdownCodeViewerOpenContext = createContext<
  ((content: MobileMarkdownCodeViewerContent) => void) | null
>(null)

type ViewerHandle = { open: (content: MobileMarkdownCodeViewerContent) => void }

export function MobileMarkdownCodeViewerHost({
  scope,
  children
}: {
  scope: string
  children: ReactNode
}) {
  const viewer = useRef<ViewerHandle>(null)
  const open = useCallback((content: MobileMarkdownCodeViewerContent) => {
    viewer.current?.open(content)
  }, [])
  return (
    <MobileMarkdownCodeViewerOpenContext value={open}>
      {children}
      <ScopedCodeViewer key={scope} ref={viewer} />
    </MobileMarkdownCodeViewerOpenContext>
  )
}

function ScopedCodeViewer({ ref }: { ref: Ref<ViewerHandle> }) {
  const [content, setContent] = useState<MobileMarkdownCodeViewerContent | null>(null)
  useImperativeHandle(ref, () => ({ open: setContent }), [])
  return content ? <MobileMarkdownCodeViewer {...content} onClose={() => setContent(null)} /> : null
}
