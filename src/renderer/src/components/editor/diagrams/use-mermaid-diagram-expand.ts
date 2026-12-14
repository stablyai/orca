import { useCallback } from 'react'
import type { RenderedMermaidDiagram } from './MermaidBlock'
import { appStoreActions } from '@/store/actions'

/** Opens a rendered diagram in the full-window pan and zoom viewer. */
export function useMermaidDiagramExpand(): (diagram: RenderedMermaidDiagram) => void {
  const openModal = appStoreActions.openModal
  return useCallback(
    (diagram: RenderedMermaidDiagram) => openModal('diagram-viewer', diagram),
    [openModal]
  )
}
