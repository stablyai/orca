import { useContext } from 'react'
import type { ExtraProps } from 'react-markdown'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { appStoreActions } from '@/store/actions'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'
import { MarkdownPreviewImageContext } from '../../markdown-preview/render-tree/MarkdownPreviewImage'
import {
  findMarkdownPreviewAnchorElement,
  getMarkdownPreviewAnchorScrollTop,
  scrollMarkdownPreviewToTopAnchor
} from '../../markdown-preview/viewport/markdown-preview-anchor-navigation'

// Jupyter's heading ids are the heading's text with dashes; the rendered ids are GitHub's slugs.
function findJupyterHeading(viewport: HTMLElement, rawAnchor: string): HTMLElement | undefined {
  const id = decodeURIComponentOrOriginal(rawAnchor)
  const headings = viewport.querySelectorAll<HTMLElement>('.markdown-body :is(h1,h2,h3,h4,h5,h6)')
  return [...headings].find(
    (heading) => (heading.textContent ?? '').trim().replaceAll(' ', '-') === id
  )
}

function scrollNotebookToAnchor(link: HTMLElement, rawAnchor: string): void {
  const viewport = link.closest<HTMLElement>('[data-ipynb-viewport]')
  if (!viewport) {
    return
  }
  const target =
    findMarkdownPreviewAnchorElement(viewport, rawAnchor) ?? findJupyterHeading(viewport, rawAnchor)
  if (!target) {
    scrollMarkdownPreviewToTopAnchor(viewport, rawAnchor)
    return
  }
  const stickyHeaderHeight = viewport.firstElementChild?.clientHeight ?? 0
  viewport.scrollTo({
    top: getMarkdownPreviewAnchorScrollTop(viewport, target) - stickyHeaderHeight
  })
}

/** A notebook's Markdown link; as a plain anchor it would resolve against the app's own page. */
export function IpynbMarkdownLink({
  node: _node,
  href,
  children,
  ...props
}: React.ComponentProps<'a'> & ExtraProps): React.JSX.Element {
  const { imageContext, sourceRuntimeEnvironmentId } = useContext(MarkdownPreviewImageContext)
  const { filePath, runtimeContext } = imageContext
  const openLink = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    // The anchor itself opens web links, and in the web client the browser opens mail.
    if (!href || (isWebClientLocation() ? /^(https?:|mailto:|\/\/)/i : /^https?:/i).test(href)) {
      return
    }
    event.preventDefault()
    if (href.startsWith('#')) {
      scrollNotebookToAnchor(event.currentTarget, href.slice(1))
    } else if (runtimeContext?.worktreeId) {
      void appStoreActions.activateMarkdownLink(href, {
        sourceFilePath: filePath,
        worktreeId: runtimeContext.worktreeId,
        worktreeRoot: runtimeContext.worktreePath ?? null,
        runtimeEnvironmentId: sourceRuntimeEnvironmentId
      })
    }
  }
  return (
    <a
      {...props}
      href={href}
      onClick={openLink}
      onDoubleClick={href ? (event) => event.stopPropagation() : undefined}
    >
      {children}
    </a>
  )
}
