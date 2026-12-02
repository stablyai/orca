import { useLayoutEffect, useSyncExternalStore } from 'react'
import { Shapes } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import type { Bot } from '../../../../shared/bot-types'
import { GentShapePicker } from './GentShapePicker'
import { turnOnGentDefaultFaces } from './gent-bot-faces'
import { useGentChatBubblesOnce } from './gent-chat-bubbles'

// App-wide, because a bot row's menu unmounts as it closes, before its dialog would open.
type Picking = { bot: Bot | null; open: boolean }

let picking: Picking = { bot: null, open: false }
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setPicking(next: Picking): void {
  picking = next
  listeners.forEach((listener) => listener())
}

/** "Change Face…" in a bot row's menu, in the sidebar and on the Bots screen alike. */
export function GentChangeFaceMenuItem({ bot }: { bot: Bot }): React.JSX.Element {
  return (
    <ContextMenuItem onSelect={() => setPicking({ bot, open: true })}>
      <Shapes className="size-3.5" />
      Change Face…
    </ContextMenuItem>
  )
}

export function GentFacePickerMount(): React.JSX.Element | null {
  const { bot, open } = useSyncExternalStore(subscribe, () => picking)
  // Before the first paint, so no bot shows its own picture for a frame.
  useLayoutEffect(turnOnGentDefaultFaces, [])
  useGentChatBubblesOnce()
  // The bot stays while the dialog closes, so it animates out.
  return bot ? (
    <GentShapePicker
      bot={bot}
      open={open}
      onOpenChange={(next) => setPicking({ bot, open: next })}
    />
  ) : null
}
