import { useContext, useEffect, useRef, useState } from 'react'
import { useSyntaxColorScheme } from '@/lib/syntax-highlighting/syntax-color-scheme'
import {
  isLivePlugin,
  usePluginListDerived
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { DocumentCodeBlockRenderer } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { NativeChatMarkdownCodeBlockContext } from '../native-chat-markdown-code-block-context'
import { NativeChatCodeBlock, extractCodeText } from './NativeChatCodeBlock'
import { requestChatBlockPreview } from './chat-block-preview-queue'
import type { ChatBlockPreview } from './plugin-chat-block'

const tones = [
  '',
  'text-chat-foreground-faint',
  'font-semibold text-chat-foreground-strong',
  'text-chat-diff-added',
  'text-chat-warning',
  'text-chat-diff-removed'
]

function Preview({ value, label }: { value: ChatBlockPreview; label: string }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if ('image' in value) {
      canvas.current?.getContext('2d')?.putImageData(value.image, 0, 0)
    }
  }, [value])
  return (
    <div
      data-native-chat-find-skip
      className="scrollbar-sleek max-h-96 overflow-auto px-3.5 pb-3 pt-1"
    >
      {'image' in value ? (
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          width={value.image.width}
          height={value.image.height}
          className="max-w-full"
        />
      ) : (
        <div className="whitespace-pre font-mono text-chat-code text-chat-code-foreground">
          {value.runs.map(({ text, tone, endByte }) => (
            <span key={endByte} className={tones[tone]}>
              {text}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

type Props = Parameters<DocumentCodeBlockRenderer>[0]

/** Only assistant replies opt in. Never send repaired or still-open fences to a plugin. */
export function NativeChatReplyCodeBlock(props: Props): React.JSX.Element {
  const { growing } = useContext(NativeChatMarkdownCodeBlockContext)
  const closed = growing ? props.fenceClosed : props.hasClosingFence
  return closed && props.language ? (
    <ClosedBlock {...props} language={props.language} />
  ) : (
    <NativeChatCodeBlock {...props} />
  )
}

function ClosedBlock(props: Props & { language: string }): React.JSX.Element {
  const language = props.language.toLowerCase()
  const matches = usePluginListDerived((plugins) =>
    plugins.filter(
      (plugin) =>
        isLivePlugin(plugin) &&
        !plugin.needsReconsent &&
        plugin.chatBlocks?.some((block) => block.language === language)
    )
  )
  // A collision must never silently select a plugin by installation order.
  if (matches.length !== 1) {
    return <NativeChatCodeBlock {...props} />
  }
  const plugin = matches[0]
  const revision = plugin.source?.contentHash ?? plugin.devChangeCount
  return (
    <PluginBlock
      key={`${plugin.pluginKey}:${plugin.version}:${revision}`}
      pluginKey={plugin.pluginKey}
      block={props}
      name={plugin.name}
    />
  )
}

function PluginBlock({
  pluginKey,
  block,
  name
}: {
  pluginKey: string
  name: string
  block: Props & { language: string }
}): React.JSX.Element {
  const dark = useSyntaxColorScheme() === 'dark'
  const source = extractCodeText(block.children)
  const language = block.language.toLowerCase()
  const [result, setResult] = useState<{
    source: string
    language: string
    dark: boolean
    value: ChatBlockPreview
  }>()
  useEffect(() => {
    if (!source || source.length > 65536) {
      return
    }
    return requestChatBlockPreview(pluginKey, language, source, dark, (value) =>
      setResult({ source, language, dark, value })
    )
  }, [pluginKey, source, language, dark])
  const preview =
    result?.source === source && result.language === language && result.dark === dark ? (
      <Preview value={result.value} label={language} />
    ) : undefined
  return <NativeChatCodeBlock {...block} preview={preview} previewName={name} />
}
