import { createContext, useContext } from 'react'
import type { Components } from 'react-markdown'
import CommentMarkdown, {
  type CommentMarkdownExtension
} from '@/components/comment-markdown/CommentMarkdown'
import { isPluginDeclarativeImageSource } from '../../../../../shared/plugins/declarative/plugin-declarative-content-props'
import {
  pluginRegisteredImageSha,
  pluginRegisteredImageSrc
} from '../../../../../shared/plugins/images/plugin-registered-image'
import {
  pluginDeclarativeGestureId,
  useGestureTrackRef
} from './plugin-declarative-gesture-geometry'
import {
  isPluginDeclarativeExternalHref,
  PluginDeclarativeHostServicesContext
} from './plugin-declarative-assets'
import { PluginDeclarativeImage } from './PluginDeclarativeImage'

const MarkdownGestureContext = createContext('')

/** Every link opens through the host's checked path, judged by the Markdown block's own settle. */
function MarkdownLink({ href, children }: { href?: string; children?: React.ReactNode }) {
  const { openLink } = useContext(PluginDeclarativeHostServicesContext)
  const gestureId = useContext(MarkdownGestureContext)
  if (!isPluginDeclarativeExternalHref(href)) {
    return <span>{children}</span>
  }
  return (
    <button
      type="button"
      role="link"
      title={href}
      className="cursor-pointer text-primary underline underline-offset-2 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      onClick={() => openLink?.(href, gestureId)}
    >
      {children}
    </button>
  )
}

// Hast property sanitize must let through to the image renderer.
const REGISTERED_IMAGE_PROPERTY = 'dataOrcaImage'

type MarkdownNode = {
  type: string
  url?: string
  identifier?: string
  data?: { hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function visitMarkdown(node: MarkdownNode, visit: (node: MarkdownNode) => void): void {
  visit(node)
  node.children?.forEach((child) => visitMarkdown(child, visit))
}

/** Why a property: Orca's shared URL transform and sanitizer drop any `src` scheme they do not
 *  know, and widening them would reach every Markdown in Orca, not only plugin panels. */
function markRegisteredImages(root: MarkdownNode): void {
  // `![alt][ref]` names its source in a `[ref]: url` definition anywhere in the document.
  const definitions = new Map<string, string>()
  visitMarkdown(root, (node) => {
    const id = node.type === 'definition' ? node.identifier?.toUpperCase() : undefined
    // The first definition of a name wins, as in CommonMark.
    if (id && !definitions.has(id)) {
      definitions.set(id, node.url ?? '')
    }
  })
  visitMarkdown(root, (node) => {
    const url =
      node.type === 'image'
        ? node.url
        : node.type === 'imageReference'
          ? definitions.get(node.identifier?.toUpperCase() ?? '')
          : undefined
    const sha256 = pluginRegisteredImageSha(url ?? '')
    if (sha256 !== null) {
      node.data = { hProperties: { [REGISTERED_IMAGE_PROPERTY]: sha256 } }
    }
  })
}

/** Only images inside the plugin or registered by its worker; any other source shows its alt text. */
function MarkdownImage({
  src,
  alt,
  'data-orca-image': registered
}: {
  src?: string | Blob
  alt?: string
  'data-orca-image'?: string
}) {
  const source = registered ? pluginRegisteredImageSrc(registered) : src
  return typeof source === 'string' && isPluginDeclarativeImageSource(source) ? (
    <PluginDeclarativeImage src={source} alt={alt ?? ''} size="full" />
  ) : alt ? (
    <span>{alt}</span>
  ) : null
}

const components: Components = { a: MarkdownLink, img: MarkdownImage }
// Stable: a new extension object would remount the rendered blocks.
const PLUGIN_MARKDOWN: CommentMarkdownExtension = {
  remarkPlugins: [() => markRegisteredImages],
  sanitizeAttributes: { img: [REGISTERED_IMAGE_PROPERTY] },
  components
}

/** GitHub-flavoured Markdown through Orca's sanitized renderer, with plugin-safe links and images. */
export function PluginDeclarativeMarkdown({ content }: { content: string }): React.JSX.Element {
  const gestureId = pluginDeclarativeGestureId.markdown(content)
  const trackRef = useGestureTrackRef(gestureId)
  return (
    <MarkdownGestureContext.Provider value={gestureId}>
      <div ref={trackRef} className="min-w-0 text-sm text-foreground">
        <CommentMarkdown
          content={content}
          variant="document"
          extension={PLUGIN_MARKDOWN}
          renderMermaid={false}
          unknownHtmlAsText
        />
      </div>
    </MarkdownGestureContext.Provider>
  )
}
