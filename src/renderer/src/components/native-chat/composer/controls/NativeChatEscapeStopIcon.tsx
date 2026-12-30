import type { CSSProperties } from 'react'
import { Square } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { NATIVE_CHAT_ESCAPE_CONFIRM_MS } from '../../../../../../shared/native-chat/input/composer/native-chat-escape-stop'

const ESCAPE_KEYCAP = 'Esc'
const RING_TIME: CSSProperties = { animationDuration: `${NATIVE_CHAT_ESCAPE_CONFIRM_MS}ms` }

/** Stop's square; once Escape is pressed, the key's name inside a ring that runs out with its window. */
export function NativeChatEscapeStopIcon({ armed }: { armed: boolean }): React.JSX.Element {
  return (
    <span aria-hidden className="absolute inset-0 grid place-items-center *:[grid-area:1/1]">
      <Square
        className={cn(
          'size-3.5 fill-current transition-[opacity,scale] duration-150 ease-out motion-reduce:transition-none',
          armed && 'scale-50 opacity-0'
        )}
      />
      <span
        className={cn(
          'text-2xs font-semibold transition-[opacity,scale] duration-150 ease-out motion-reduce:transition-none',
          !armed && 'scale-75 opacity-0'
        )}
      >
        {ESCAPE_KEYCAP}
      </span>
      {armed ? (
        <span className="relative size-full duration-150 animate-in fade-in motion-reduce:animate-none">
          <HalfRing side="right" />
          <HalfRing side="left" />
        </span>
      ) : null}
    </span>
  )
}

/** Each half turns out of its own clip, so the countdown is transforms only and streaming can't stutter it. */
function HalfRing({ side }: { side: 'left' | 'right' }): React.JSX.Element {
  const right = side === 'right'
  return (
    <span className={cn('absolute inset-y-0 w-1/2 overflow-hidden', right ? 'right-0' : 'left-0')}>
      <span
        className={cn(
          'absolute inset-y-0 w-[200%]',
          right
            ? 'native-chat-escape-ring-right right-0'
            : 'native-chat-escape-ring-left left-0 rotate-180'
        )}
        style={RING_TIME}
      >
        <svg viewBox="0 0 32 32" className="size-full">
          <path d="M16 1a15 15 0 0 1 0 30" fill="none" stroke="currentColor" strokeWidth={2} />
        </svg>
      </span>
    </span>
  )
}
