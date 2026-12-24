import { DictationPillShell } from '../dictation/DictationPillShell'
import { LiveCallControlRow } from './LiveCallPanel'
import { useLiveCall, useLiveCallStripVisible } from './live-call-store'

/** Keeps a running call in sight, with mute and end, while its chat is off screen. */
export function LiveCallPill(): React.JSX.Element | null {
  const live = useLiveCall((state) => state.phase !== 'idle')
  const stripVisible = useLiveCallStripVisible()
  if (!live || stripVisible) {
    return null
  }
  return (
    <DictationPillShell anchor={null} testId="live-call-pill" className="text-xs">
      <div className="min-w-0 flex-1 text-muted-foreground">
        <LiveCallControlRow />
      </div>
    </DictationPillShell>
  )
}
