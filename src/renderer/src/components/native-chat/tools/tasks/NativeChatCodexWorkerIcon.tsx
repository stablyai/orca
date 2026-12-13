import { AgentIcon } from '@/components/agent/icons/AgentIcon'

export function NativeChatCodexWorkerIcon(): React.JSX.Element {
  return (
    <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
      <AgentIcon agent="codex" className="size-3.5" />
    </span>
  )
}
