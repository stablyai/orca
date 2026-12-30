import type React from 'react'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import type { PrimaryAction } from '@/lib/source-control/actions/source-control-primary-action-types'

export function handleSourceControlCommitShortcut(
  event: React.KeyboardEvent<HTMLElement>,
  primaryAction: Pick<PrimaryAction, 'disabled' | 'kind'>,
  onCommit: () => void
): void {
  if (primaryAction.disabled || primaryAction.kind !== 'commit' || !isScreenSubmitShortcut(event)) {
    return
  }
  // Scope the shortcut to Source Control so editor/terminal/other sidebar keystrokes cannot commit.
  // Why: React portals (the AI Fix prompt) bubble through the panel while rendered outside its DOM.
  if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  onCommit()
}
