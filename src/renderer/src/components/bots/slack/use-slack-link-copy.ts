// Copying Slack's approval link, to open it in another browser or on another device.
import { useCallback, useEffect, useRef } from 'react'
import type { SlackInstallLink } from './slack-install-link'
import type { BotSlackSetupStep } from './slack-setup-step'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'

// False when the clipboard refused: the link still shows, to copy by hand. Null once another link
// replaced it, so a late result never marks the new link.
export function useSlackLinkCopy(
  step: BotSlackSetupStep,
  wait: (teamId: string, link: SlackInstallLink, copied: boolean) => void
): (byHand?: boolean) => Promise<boolean | null> {
  // The step now, for an async action that must not overwrite a newer one.
  const latestStep = useRef(step)
  useEffect(() => void (latestStep.current = step))

  return useCallback(
    async (byHand = false): Promise<boolean | null> => {
      if ((step.kind !== 'ready' && step.kind !== 'waiting') || !step.link) {
        return null
      }
      let copied = byHand
      if (!byHand) {
        try {
          await window.api.ui.writeClipboardText(step.link.authorizeUrl)
          copied = true
        } catch (error) {
          if (isSupersededClipboardWriteError(error)) {
            return null
          }
        }
      }
      // A new link got meanwhile stays: the copied one is no longer the attempt on screen.
      const now = latestStep.current
      if ((now.kind !== 'ready' && now.kind !== 'waiting') || now.link !== step.link) {
        return null
      }
      wait(step.teamId, step.link, copied)
      return copied
    },
    [step, wait]
  )
}
