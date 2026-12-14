import { AlertTriangle, ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'

// Claude Code repeats this note across a session resumed under another org and it asks
// nothing of the reader, so its heading is enough until opened.
const TITLE = "Claude can't use thinking from another organization"

/** The explanation under the heading, or null when the text is not this note. */
export function foreignOrgThinkingDetail(text: string): string | null {
  const newline = text.indexOf('\n')
  if (newline === -1 || text.slice(0, newline).trim() !== TITLE) {
    return null
  }
  return text.slice(newline + 1).trim() || null
}

export function NativeChatForeignOrgThinkingNotice({
  detail
}: {
  detail: string
}): React.JSX.Element {
  return (
    <div className="rounded-md border border-border bg-muted/20 px-3 py-1.5 text-sm">
      <Collapsible>
        <CollapsibleTrigger variant="chat">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-chat-warning" />
          <span className="min-w-0 text-chat-warning">{TITLE}</span>
          <ChevronRight
            aria-hidden="true"
            className="mt-1 size-3.5 shrink-0 transition-transform duration-150 group-data-[state=open]:rotate-90 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="mt-1 whitespace-pre-wrap break-words pb-0.5 pl-5 text-chat-foreground-faint">
            {detail.split(/(https:\/\/\S+)/).map((part, index) =>
              index % 2 === 1 ? (
                <a
                  key={part}
                  href={part}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2 hover:text-chat-foreground"
                >
                  {part}
                </a>
              ) : (
                part
              )
            )}
          </p>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
