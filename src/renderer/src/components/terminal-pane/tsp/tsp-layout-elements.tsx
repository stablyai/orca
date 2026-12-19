import { useRef } from 'react'
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import {
  readBoolean,
  readEnum,
  readNumber,
  readString,
  readStringArray,
  readText,
  readTone
} from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { TSP_NOTICE_CLAMP_CLASS, TspNoticeToggle, useTspNoticeClamp } from './TspNoticeClamp'
import type { TspElementMap } from './tsp-element-types'
import { TspChildren } from './TspNodeView'
import { TspRichText } from './TspRichText'
import { TspAnsiText } from './TspAnsiText'
import { TSP_CARD_ELEMENTS } from './TspCardElement'
import { tspComposerPartClass } from './tsp-composer-part-classes'
import {
  TSP_ALIGN_CLASS,
  TSP_CHAT_PART_CLASS,
  TSP_GAP_CLASS,
  TSP_JUSTIFY_CLASS,
  TSP_SPACER_CLASS,
  tspChatPart
} from './tsp-layout-styles'
import { TSP_TONE_TEXT_CLASS } from './tsp-tone-classes'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

// omp blocks between chat parts: transcript rhythm and quiet footers.
const OMP_ROLE_CLASS: Readonly<Record<string, string>> = {
  'omp.block': 'py-1.5',
  // The copy icon leads the stats; the `·` omp puts after it would start the line.
  'omp.turn.usage':
    'flex-nowrap text-xs text-chat-foreground-faint [&>[data-tsp-kind=icon]]:-ml-1 [&>[data-tsp-kind=icon]+[data-tsp-separator]]:hidden',
  'omp.usage.turn': 'text-xs text-chat-foreground-faint',
  'omp.assistant.spoken': 'text-xs text-chat-foreground-faint',
  'omp.run.foot': 'text-xs text-chat-foreground-faint'
}

function roleClass(node: TspDocNode): string {
  const role = readString(node.props, 'role')
  return role ? (OMP_ROLE_CLASS[role] ?? '') : ''
}

/** Tone colours text, except on chat notices, which stay quiet unless they warn. */
function toneClass(node: TspDocNode, notice: boolean): string {
  const tone = readTone(node.props)
  if (!tone || (notice && tone !== 'warning' && tone !== 'error')) {
    return ''
  }
  return TSP_TONE_TEXT_CLASS[tone]
}

function TspColElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const box = useTspBoxProps(node)
  const part = tspChatPart(node)
  const gap = readString(node.props, 'gap')
  const align = readString(node.props, 'align')
  // An empty container (a reply before its first token) takes no slot in its parent's gap.
  if (node.children.length === 0) {
    return null
  }
  return (
    <div
      {...tspBoxDomProps(box)}
      data-tsp-chat-part={part}
      className={cn(
        'flex min-w-0 flex-col',
        gap && TSP_GAP_CLASS[gap],
        align && align !== 'baseline' && TSP_ALIGN_CLASS[align],
        part && TSP_CHAT_PART_CLASS[part],
        roleClass(node),
        toneClass(node, part === 'notice'),
        box.clickable && 'cursor-pointer',
        tspComposerPartClass(node)
      )}
    >
      <TspChildren node={node} />
    </div>
  )
}

function TspRowElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const box = useTspBoxProps(node)
  const part = tspChatPart(node)
  const rowRef = useRef<HTMLDivElement>(null)
  const notice = useTspNoticeClamp(rowRef, part === 'notice' && !box.clickable, node)
  const gap = readString(node.props, 'gap')
  const align = readString(node.props, 'align') ?? 'center'
  const justify = readString(node.props, 'justify')
  if (node.children.length === 0) {
    return null
  }
  return (
    <div
      {...tspBoxDomProps(box)}
      ref={rowRef}
      data-tsp-chat-part={part}
      className={cn(
        'flex min-w-0 flex-row',
        notice.clamped && TSP_NOTICE_CLAMP_CLASS,
        gap && TSP_GAP_CLASS[gap],
        TSP_ALIGN_CLASS[align],
        justify && TSP_JUSTIFY_CLASS[justify],
        readBoolean(node.props, 'wrap') === true && 'flex-wrap',
        part && TSP_CHAT_PART_CLASS[part],
        roleClass(node),
        toneClass(node, part === 'notice'),
        box.clickable && 'cursor-pointer rounded-md hover:bg-accent/20',
        tspComposerPartClass(node)
      )}
    >
      <TspChildren node={node} />
      {notice.toggle ? <TspNoticeToggle open={notice.open} onToggle={notice.toggle} /> : null}
    </div>
  )
}

function TspSpacerElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const size = readEnum(node.props, 'size', ['none', 'xs', 'sm', 'md', 'lg'])
  // A spacer in a row pushes its siblings apart; in a column it is vertical room.
  return (
    <div
      aria-hidden
      data-tsp-id={node.id}
      data-tsp-kind="spacer"
      className={cn(
        'shrink-0 grow-0 [.flex-row>&]:h-auto [.flex-row>&]:grow',
        TSP_SPACER_CLASS[size ?? 'sm']
      )}
    />
  )
}

function TspRuleElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const label = readText(node.props, 'label')
  if (label.length === 0) {
    return (
      <hr
        data-tsp-id={node.id}
        data-tsp-kind="rule"
        className="my-1 h-px w-full border-0 bg-border"
      />
    )
  }
  return (
    <div
      role="separator"
      data-tsp-id={node.id}
      data-tsp-kind="rule"
      className="my-1 flex w-full items-center gap-2 text-2xs text-chat-foreground-faint"
    >
      <span aria-hidden className="h-px flex-1 bg-border" />
      <TspRichText spans={label} className="whitespace-nowrap" />
      <span aria-hidden className="h-px flex-1 bg-border" />
    </div>
  )
}

/** Pre-rendered rows: the program's fallback for something it could not describe natively. */
function TspRowsElement({ node }: { node: TspDocNode }): React.JSX.Element | null {
  const lines = readStringArray(node.props, 'lines')
  if (lines.length === 0) {
    return null
  }
  const cols = readNumber(node.props, 'cols')
  return (
    <pre
      data-tsp-id={node.id}
      data-tsp-kind="rows"
      className="scrollbar-sleek m-0 max-w-full overflow-x-auto font-mono text-chat-code leading-normal text-chat-foreground"
      style={cols ? { width: `${cols}ch` } : undefined}
    >
      <TspAnsiText text={lines.join('\n')} />
    </pre>
  )
}

export const TSP_LAYOUT_ELEMENTS: TspElementMap = {
  col: TspColElement,
  row: TspRowElement,
  spacer: TspSpacerElement,
  rule: TspRuleElement,
  rows: TspRowsElement,
  ...TSP_CARD_ELEMENTS
}
