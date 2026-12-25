import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import {
  isMarkdownCarouselLanguage,
  parseMarkdownImageCarousel
} from '../../../../../../shared/markdown/markdown-carousel'
import { resolveImageAbsolutePath } from '../../markdown/link-routing/markdown-preview-links'
import { MARKDOWN_FRONT_MATTER_FORMATS } from '../../markdown/source-scanning/markdown-frontmatter'
import {
  getLocalImageCacheKey,
  loadLocalImageAbsolutePath
} from '../../document-images/useLocalImageSrc'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { documentResourceAccess } from '@/lib/files/access/local-file-access'

export const MARKDOWN_PREVIEW_LOCAL_IMAGE_PREWARM_LIMIT = 64
export const MARKDOWN_PREVIEW_LOCAL_IMAGE_PREWARM_CONCURRENCY = 4

type MarkdownImageRuntimeContext = Omit<RuntimeFileOperationArgs, 'connectionId'> & {
  connectionId?: string | null
}

export type MarkdownPreviewLocalImageCandidate = {
  absolutePath: string
  cacheKey: string
  rawSrc: string
}

type MarkdownImageAstNode = {
  children?: MarkdownImageAstNode[]
  identifier?: string
  lang?: string | null
  type?: string
  url?: string
  value?: string
}

type ExtractLocalImageCandidatesOptions = {
  connectionId?: string | null
  limit?: number
  /** `null`: the owner is unresolved, so nothing is read. */
  runtimeContext?: MarkdownImageRuntimeContext | null
}

type PrewarmMarkdownPreviewLocalImagesOptions = ExtractLocalImageCandidatesOptions & {
  concurrency?: number
  loadImage?: (candidate: MarkdownPreviewLocalImageCandidate) => Promise<unknown>
}

export type MarkdownPreviewLocalImagePrewarm = {
  cancel: () => void
  done: Promise<void>
}

function normalizeReferenceIdentifier(identifier: string): string {
  return identifier.trim().replace(/\s+/g, ' ').toLowerCase()
}

function collectImageDefinitions(
  node: MarkdownImageAstNode,
  definitions: Map<string, string>
): void {
  if (
    node.type === 'definition' &&
    typeof node.identifier === 'string' &&
    typeof node.url === 'string'
  ) {
    definitions.set(normalizeReferenceIdentifier(node.identifier), node.url)
  }
  for (const child of node.children ?? []) {
    collectImageDefinitions(child, definitions)
  }
}

const localImageParser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter, MARKDOWN_FRONT_MATTER_FORMATS)
  .freeze()

export function extractMarkdownPreviewLocalImageCandidates(
  markdown: string,
  filePath: string,
  options: ExtractLocalImageCandidatesOptions = {}
): MarkdownPreviewLocalImageCandidate[] {
  const limit = Math.max(0, options.limit ?? MARKDOWN_PREVIEW_LOCAL_IMAGE_PREWARM_LIMIT)
  if (limit === 0 || options.runtimeContext === null || !markdown.includes('![')) {
    return []
  }

  // Extract parser nodes so prewarming matches Markdown images/references/tables without accidentally including HTML img tags.
  const tree: MarkdownImageAstNode = localImageParser.parse(markdown)
  const definitions = new Map<string, string>()
  const candidates: MarkdownPreviewLocalImageCandidate[] = []
  const seenCacheKeys = new Set<string>()

  collectImageDefinitions(tree, definitions)

  function appendRawSrc(rawSrc: string): void {
    if (candidates.length >= limit) {
      return
    }
    const absolutePath = resolveImageAbsolutePath(rawSrc, filePath)
    if (!absolutePath) {
      return
    }
    const cacheKey = getLocalImageCacheKey(
      absolutePath,
      options.connectionId,
      options.runtimeContext ?? undefined,
      documentResourceAccess(filePath)
    )
    if (seenCacheKeys.has(cacheKey)) {
      return
    }
    seenCacheKeys.add(cacheKey)
    candidates.push({ absolutePath, cacheKey, rawSrc })
  }

  function visit(node: MarkdownImageAstNode): void {
    if (candidates.length >= limit) {
      return
    }
    if (node.type === 'image' && typeof node.url === 'string') {
      appendRawSrc(node.url)
    } else if (node.type === 'imageReference' && typeof node.identifier === 'string') {
      const rawSrc = definitions.get(normalizeReferenceIdentifier(node.identifier))
      if (rawSrc) {
        appendRawSrc(rawSrc)
      }
    } else if (
      node.type === 'code' &&
      isMarkdownCarouselLanguage(node.lang) &&
      typeof node.value === 'string'
    ) {
      for (const slide of parseMarkdownImageCarousel(node.value) ?? []) {
        appendRawSrc(slide.src)
      }
    }
    for (const child of node.children ?? []) {
      visit(child)
    }
  }

  visit(tree)
  return candidates
}

export function prewarmMarkdownPreviewLocalImages(
  markdown: string,
  filePath: string,
  options: PrewarmMarkdownPreviewLocalImagesOptions = {}
): MarkdownPreviewLocalImagePrewarm {
  const candidates = extractMarkdownPreviewLocalImageCandidates(markdown, filePath, options)
  const concurrency = Math.max(
    1,
    options.concurrency ?? MARKDOWN_PREVIEW_LOCAL_IMAGE_PREWARM_CONCURRENCY
  )
  const loadImage =
    options.loadImage ??
    ((candidate: MarkdownPreviewLocalImageCandidate) =>
      loadLocalImageAbsolutePath(
        candidate.absolutePath,
        options.connectionId,
        options.runtimeContext,
        documentResourceAccess(filePath)
      ))
  let cancelled = false
  let nextIndex = 0
  let activeCount = 0
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })

  const settleIfFinished = (): void => {
    if ((cancelled || nextIndex >= candidates.length) && activeCount === 0) {
      resolveDone()
    }
  }

  const scheduleNext = (): void => {
    while (!cancelled && activeCount < concurrency && nextIndex < candidates.length) {
      const candidate = candidates[nextIndex]
      nextIndex += 1
      if (!candidate) {
        continue
      }
      activeCount += 1
      let loadPromise: Promise<unknown>
      try {
        loadPromise = loadImage(candidate)
      } catch {
        loadPromise = Promise.resolve()
      }
      loadPromise
        .catch(() => undefined)
        .finally(() => {
          activeCount -= 1
          scheduleNext()
          settleIfFinished()
        })
    }
    settleIfFinished()
  }

  scheduleNext()

  return {
    cancel: () => {
      cancelled = true
      settleIfFinished()
    },
    done
  }
}
