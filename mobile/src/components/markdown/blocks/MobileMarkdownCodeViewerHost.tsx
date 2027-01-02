import {
  createContext,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref
} from 'react'
import { updateScopedCodeViewerContent } from './mobile-markdown-code-viewer-state'
import {
  MobileMarkdownCodeViewer,
  type MobileMarkdownCodeViewerContent
} from './MobileMarkdownCodeViewer'

type ActiveViewer = { sourceKey: string; content: MobileMarkdownCodeViewerContent }

export type MobileMarkdownCodeViewerActions = {
  open: (sourceKey: string, content: MobileMarkdownCodeViewerContent) => void
  update: (sourceKey: string, content: MobileMarkdownCodeViewerContent) => void
}

export const MobileMarkdownCodeViewerOpenContext =
  createContext<MobileMarkdownCodeViewerActions | null>(null)

type ViewerHandle = MobileMarkdownCodeViewerActions

export function MobileMarkdownCodeViewerHost({
  scope,
  children
}: {
  scope: string
  children: ReactNode
}) {
  const viewer = useRef<ViewerHandle>(null)
  const open = useCallback((sourceKey: string, content: MobileMarkdownCodeViewerContent) => {
    viewer.current?.open(sourceKey, content)
  }, [])
  const update = useCallback((sourceKey: string, content: MobileMarkdownCodeViewerContent) => {
    viewer.current?.update(sourceKey, content)
  }, [])
  const actions = useMemo(() => ({ open, update }), [open, update])
  return (
    <MobileMarkdownCodeViewerOpenContext value={actions}>
      {children}
      <ScopedCodeViewer key={scope} ref={viewer} />
    </MobileMarkdownCodeViewerOpenContext>
  )
}

function ScopedCodeViewer({ ref }: { ref: Ref<ViewerHandle> }) {
  const [active, setActive] = useState<ActiveViewer | null>(null)
  useImperativeHandle(
    ref,
    () => ({
      open: (sourceKey, content) => setActive({ sourceKey, content }),
      update: (sourceKey, content) =>
        setActive((current) => updateScopedCodeViewerContent(current, sourceKey, content))
    }),
    []
  )
  return active ? (
    <MobileMarkdownCodeViewer {...active.content} onClose={() => setActive(null)} />
  ) : null
}
