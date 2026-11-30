import { useContext, useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  isToolCallBlock,
  isToolResultBlock,
  type NativeChatBlock,
  type NativeChatToolResultBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import {
  NativeChatCommandMetadata,
  NativeChatSearchResults,
  NativeChatMcpToolName
} from './NativeChatToolAnnotations'
import { NativeChatToolIcon } from './NativeChatToolIcon'
import { NativeChatToolFileTarget } from './NativeChatToolFileTarget'
import { NativeChatDiffView } from '../diffs/NativeChatDiffView'
import { NativeChatHighlightedCode } from '../../markdown/code/NativeChatHighlightedCode'
import { nativeChatToolRowSummary, nativeChatToolRowVerb } from './native-chat-tool-line-label'
import { NATIVE_CHAT_TOOL_ACTIVITY_COPY } from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import { nativeChatToolLineView } from '../../../../../../shared/native-chat/tools/native-chat-tool-line-view'
import {
  mcpToolIdentity,
  type NativeChatWebSearchResult
} from '../../../../../../shared/native-chat/tools/native-chat-tool-identity'
import {
  formatToolInput,
  truncateToolDetail
} from '../../../../../../shared/native-chat/tools/native-chat-tool-summary'
import {
  diffFromText,
  diffFromToolCall
} from '../../../../../../shared/native-chat/tools/native-chat-diff'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { NativeChatToolOutput } from './NativeChatToolOutput'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'

const TARGET_CLASS =
  'min-w-0 truncate text-chat-foreground transition-colors group-hover/tool-line:text-chat-foreground-strong'

/** Mount detail separately so collapsed rows do no diff work. */
function ToolLineDetail({
  block,
  body,
  fullCommand,
  commandLanguage,
  showInput,
  results
}: {
  block: NativeChatBlock
  body: NativeChatToolResultBlock | undefined
  fullCommand: string | null
  commandLanguage: string | null
  showInput: boolean
  results: NativeChatWebSearchResult[]
}): React.JSX.Element {
  const diff = isToolCallBlock(block)
    ? diffFromToolCall(block.name, block.input)
    : isToolResultBlock(block)
      ? diffFromText(block.output)
      : null
  const detail =
    showInput && isToolCallBlock(block)
      ? truncateToolDetail(formatToolInput(block.input))
      : fullCommand
  return (
    <div className="ml-6 space-y-1.5 py-1">
      {results.length > 0 ? <NativeChatSearchResults results={results} /> : null}
      {diff ? <NativeChatDiffView lines={diff} /> : null}
      {detail && (showInput || !diff) ? (
        <pre
          data-native-chat-code-content
          className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-chat-code-border bg-chat-code-surface p-2 font-mono text-chat-code text-chat-foreground scrollbar-sleek"
        >
          {commandLanguage ? (
            <NativeChatHighlightedCode code={detail} language={commandLanguage} />
          ) : (
            detail
          )}
        </pre>
      ) : null}
      {body ? <NativeChatToolOutput body={body} /> : null}
    </div>
  )
}

/** A tool sentence with its output behind its own remembered disclosure. */
export function NativeChatToolLine({
  block,
  result,
  disclosureKey,
  standalone,
  runStatus
}: {
  block: NativeChatBlock
  /** Pair output with its call instead of adding a separate Result row. */
  result?: NativeChatToolResultBlock
  /** Identity this line's open state is remembered under while it is unmounted. */
  disclosureKey?: string
  standalone?: boolean
  runStatus?: React.ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  const { open: expanded, setOpen: setExpanded } = useNativeChatDisclosure(disclosureKey, false)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)

  const view = useMemo(
    () =>
      isToolCallBlock(block) || isToolResultBlock(block)
        ? nativeChatToolLineView(block, result)
        : null,
    [block, result]
  )
  const isCall = isToolCallBlock(block)
  if (!view) {
    return null
  }
  const name = isCall
    ? block.name
    : t('components.native-chat.tool.result', NATIVE_CHAT_TOOL_ACTIVITY_COPY.result)
  const { label: sharedLabel, body, resultPreview, failed, results } = view
  const label = sharedLabel && {
    ...sharedLabel,
    verb: sharedLabel.verb === null ? null : nativeChatToolRowVerb(sharedLabel.verb, t)
  }
  const mcp = isCall ? mcpToolIdentity(name, block.mcpIdentity) : null
  const summary =
    isCall && !mcp && sharedLabel ? nativeChatToolRowSummary(block, sharedLabel) : null
  const fullCommand = summary?.command ?? label?.commandDetail ?? null
  const showInput = mcp !== null && isCall && block.input != null && block.input !== ''
  const hasDetail = view.hasDetail || showInput || fullCommand !== null
  const commandAlone = label?.command === true && label.verb !== null && label.target.length > 0
  const hasCommandPreview = Boolean(summary?.command)

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          if (hasDetail) {
            if (standalone && !expanded) {
              transcriptScroll?.readerLeavesEnd()
            }
            setExpanded(!expanded)
          }
        }}
        className={cn(
          'group/tool-line flex min-h-6.5 w-full items-center gap-2 rounded-md text-left font-sans text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          hasDetail ? 'cursor-pointer' : 'cursor-default'
        )}
        aria-expanded={hasDetail ? expanded : undefined}
      >
        {isCall ? (
          <NativeChatToolIcon
            mcpIdentity={block.mcpIdentity}
            rowWord={name}
            input={block.input}
            className={cn(
              failed ? 'text-destructive/70' : 'text-chat-foreground-faint',
              hasCommandPreview && 'mt-1 self-start'
            )}
          />
        ) : (
          /* Translated result labels identify no tool category; reserve an empty slot for alignment. */
          <span aria-hidden className="size-4 shrink-0" />
        )}
        {summary ? (
          <span className="min-w-0 flex-1 py-0.5 leading-relaxed">
            <span className={cn('block', TARGET_CLASS)} title={summary.text}>
              {summary.text}
            </span>
            {summary.command ? (
              <span
                className="mt-0.5 block truncate font-mono text-chat-code text-chat-foreground-faint"
                title={summary.command}
              >
                {summary.command}
              </span>
            ) : null}
          </span>
        ) : (
          <>
            {label?.verb && label.verb !== name ? <span className="sr-only">{name} </span> : null}
            {commandAlone ? (
              <span className="sr-only">{label?.verb} </span>
            ) : (
              <span
                className={cn(
                  'text-chat-foreground-faint transition-colors group-hover/tool-line:text-chat-foreground',
                  label?.verb ? 'shrink-0' : 'min-w-0 truncate'
                )}
              >
                {label?.verb ?? (mcp ? <NativeChatMcpToolName name={name} identity={mcp} /> : name)}
              </span>
            )}
            {mcp ? null : label?.filePath ? (
              <NativeChatToolFileTarget
                path={label.filePath}
                label={label.target}
                className={TARGET_CLASS}
              />
            ) : (label?.target ?? resultPreview) ? (
              <span className={TARGET_CLASS} title={label?.title ?? resultPreview}>
                {label?.target ?? resultPreview}
              </span>
            ) : null}
          </>
        )}
        <span
          className={cn(
            'ml-auto flex shrink-0 items-center gap-1.5 pl-2',
            hasCommandPreview && 'h-6 self-start'
          )}
        >
          {isCall ? <NativeChatCommandMetadata block={block} /> : null}
          {runStatus}
          {hasDetail ? (
            <ChevronRight
              className={cn(
                'size-3.5 shrink-0 text-chat-foreground-faint transition-transform motion-reduce:transition-none',
                expanded && 'rotate-90'
              )}
            />
          ) : null}
        </span>
      </button>
      {hasDetail ? (
        <NativeChatExpandable open={expanded}>
          <ToolLineDetail
            block={block}
            body={body}
            fullCommand={fullCommand}
            commandLanguage={label?.commandLanguage ?? null}
            showInput={showInput}
            results={results}
          />
        </NativeChatExpandable>
      ) : null}
    </div>
  )
}
