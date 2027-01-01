import { useCallback, useEffect, useRef } from 'react'
import { routeMarkdownHref } from '../markdown/links/markdown-href-routing'
import type {
  MobileRichMarkdownCommand,
  MobileRichMarkdownEditorMessage,
  MobileRichMarkdownEditorProps,
  MobileRichMarkdownEditorTransport
} from './mobile-rich-markdown-editor-contract'

function normalizeExternalEditorUrl(value: string): string | null {
  const url = value.trim()
  if (!url) {
    return null
  }
  for (let index = 0; index < url.length; index += 1) {
    const code = url.charCodeAt(index)
    if (code <= 32 || code === 127) {
      return null
    }
  }
  if (/^mailto:/i.test(url)) {
    return url
  }
  if (!/^https?:\/\//i.test(url)) {
    return null
  }
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null
  } catch {
    return null
  }
}

type RichMarkdownEditorLinkAction =
  | { kind: 'external'; url: string }
  | { kind: 'file'; pathText: string }
  | { kind: 'none' }

/** Route an editor link tap: web/mailto links open externally, file links route to the host opener, and unsafe schemes are dropped. */
export function classifyRichMarkdownEditorLink(rawUrl: string): RichMarkdownEditorLinkAction {
  const url = normalizeExternalEditorUrl(rawUrl)
  if (url) {
    return { kind: 'external', url }
  }
  const route = routeMarkdownHref(rawUrl)
  return route.kind === 'file' ? { kind: 'file', pathText: route.pathText } : { kind: 'none' }
}

export function useMobileRichMarkdownEditorController({
  content,
  savedFrom,
  editable,
  onChange,
  onFormatStateChange,
  onOpenLink,
  onOpenFile,
  transport
}: MobileRichMarkdownEditorProps & { transport: MobileRichMarkdownEditorTransport }) {
  const readyRef = useRef(false)
  const documentGenerationRef = useRef(0)
  const currentEditorContentRef = useRef<string | null>(null)

  const applyContent = useCallback(
    (nextContent: string) => {
      documentGenerationRef.current += 1
      currentEditorContentRef.current = nextContent
      transport.setMarkdown(nextContent, documentGenerationRef.current)
    },
    [transport]
  )

  useEffect(() => {
    if (!readyRef.current || currentEditorContentRef.current === content) {
      return
    }
    if (currentEditorContentRef.current === savedFrom) {
      currentEditorContentRef.current = content
      return
    }
    applyContent(content)
  }, [applyContent, content, savedFrom])

  useEffect(() => {
    if (readyRef.current) {
      transport.setEditable(editable)
    }
  }, [editable, transport])

  const handleMessage = useCallback(
    (message: Partial<MobileRichMarkdownEditorMessage>) => {
      if (message.type === 'ready') {
        readyRef.current = true
        applyContent(content)
        transport.setEditable(editable)
        return
      }
      if (
        message.type === 'change' &&
        typeof message.markdown === 'string' &&
        message.generation === documentGenerationRef.current
      ) {
        currentEditorContentRef.current = message.markdown
        onChange(message.markdown)
        return
      }
      if (message.type === 'openLink' && typeof message.url === 'string') {
        const action = classifyRichMarkdownEditorLink(message.url)
        if (action.kind === 'external') {
          onOpenLink(action.url)
        } else if (action.kind === 'file') {
          onOpenFile?.(action.pathText)
        }
        return
      }
      if (message.type === 'formatState' && Array.isArray(message.active)) {
        onFormatStateChange?.({ focused: message.focused === true, active: message.active })
      }
    },
    [
      applyContent,
      content,
      editable,
      onChange,
      onFormatStateChange,
      onOpenFile,
      onOpenLink,
      transport
    ]
  )

  const runCommand = useCallback(
    (command: MobileRichMarkdownCommand) => transport.runCommand(command),
    [transport]
  )

  return { handleMessage, runCommand }
}
