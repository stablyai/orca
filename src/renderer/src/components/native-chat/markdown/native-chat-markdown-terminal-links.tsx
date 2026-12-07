// An agent's `[words](terminal:<handle>)` or `[words](terminal:<env>:<handle>)` in Bot Chat,
// Bot Items, or native chat: clicking jumps straight to that worktree and terminal tab.
import {
  useContext,
  type ComponentPropsWithoutRef,
  type ElementType,
  type KeyboardEvent
} from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { openDesktopTerminalLink } from '@/lib/workspace/activation/open-terminal-link'
import { useAppStore } from '@/store'
import {
  parseBotTerminalReference,
  type BotTerminalReference
} from '../../../../../shared/bots/bot-terminal-references'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { NativeChatLinkPeekContext } from '../links/previews/native-chat-link-peek-context'

// Hast property sanitize must let through to the span renderer.
const TERMINAL_PROPERTY = 'dataOrcaBotTerminal'

type MarkdownNode = {
  type: string
  url?: string
  data?: { hName?: string; hProperties?: Record<string, string> }
  children?: MarkdownNode[]
}

function markTerminalLinks(node: MarkdownNode): void {
  for (const child of node.children ?? []) {
    const parsed = child.type === 'link' ? parseBotTerminalReference(child.url) : null
    if (parsed === null || !child.url) {
      markTerminalLinks(child)
      continue
    }
    child.data = { hName: 'span', hProperties: { [TERMINAL_PROPERTY]: child.url } }
  }
}

type SpanProps = ComponentPropsWithoutRef<'span'> & ExtraProps

/** Terminal links; `span` draws every other span (items, mentions, visuals). */
export function createNativeChatTerminalLinkExtension(
  span?: Components['span']
): Pick<CommentMarkdownExtension, 'remarkPlugins' | 'sanitizeAttributes' | 'components'> {
  const Span: ElementType = span ?? 'span'
  function TerminalLink({
    reference,
    children
  }: {
    reference: BotTerminalReference
    children: React.ReactNode
  }) {
    const { runtimeEnvironmentId } = useContext(NativeChatLinkPeekContext)
    const activeHostId = useAppStore((state) => state.activeWorkspaceExecutionHostId ?? null)
    const parsedActiveHost = parseExecutionHostId(activeHostId)
    const currentEnvironmentId =
      runtimeEnvironmentId !== undefined
        ? runtimeEnvironmentId
        : parsedActiveHost?.kind === 'runtime'
          ? parsedActiveHost.environmentId
          : null
    const open = (): void => {
      void openDesktopTerminalLink(reference, currentEnvironmentId)
    }
    return (
      <a
        role="link"
        tabIndex={0}
        className="cursor-pointer underline"
        onClick={open}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === 'Enter') {
            open()
          }
        }}
      >
        {children}
      </a>
    )
  }
  function TerminalLinkSpan({
    node: _node,
    'data-orca-bot-terminal': target,
    ...props
  }: SpanProps & { 'data-orca-bot-terminal'?: string }): React.JSX.Element {
    const reference = target === undefined ? null : parseBotTerminalReference(target)
    return reference === null ? (
      <Span {...props} />
    ) : (
      <TerminalLink reference={reference}>{props.children}</TerminalLink>
    )
  }
  return {
    remarkPlugins: [() => markTerminalLinks],
    sanitizeAttributes: { span: [TERMINAL_PROPERTY] },
    components: { span: TerminalLinkSpan }
  }
}
