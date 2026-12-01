import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useLivePaneForegroundAgent } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { paneClaudeTarget } from '../../host-state/terminal-pane-claude-target'
import { PaneTopWarningBanner } from '../../appearance/pane-top-banner/PaneTopWarningBanner'

const RESIZE_RECHECK_MS = 300

function useClaudeDiffPanelMayAutoOpen(
  ptyId: string,
  tabId: string,
  container: HTMLElement,
  wanted: boolean
): boolean {
  const [mayAutoOpen, setMayAutoOpen] = useState(false)
  useEffect(() => {
    const target = wanted ? paneClaudeTarget(tabId) : null
    if (!target) {
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let latestRequest = 0
    const ask = (): void => {
      // Why the sequence: answers can land out of order, and only the newest describes the pane.
      const request = (latestRequest += 1)
      void window.api.pty
        .claudeDiffPanelMayAutoOpen(ptyId, target)
        .catch(() => false)
        .then((answer) => {
          if (!cancelled && request === latestRequest) {
            setMayAutoOpen(answer)
          }
        })
    }
    ask()
    // Why re-ask on resize: main judges the panel's width gate from the pane's current columns.
    let initialNotification = true
    const observer = new ResizeObserver(() => {
      if (initialNotification) {
        initialNotification = false
        return
      }
      clearTimeout(timer)
      timer = setTimeout(ask, RESIZE_RECHECK_MS)
    })
    observer.observe(container)
    return () => {
      cancelled = true
      clearTimeout(timer)
      observer.disconnect()
      setMayAutoOpen(false)
    }
  }, [wanted, ptyId, tabId, container])
  return mayAutoOpen
}

/** Explain Claude’s own wide-pane diff panel only while saved config still allows it to open automatically. */
export function ClaudeDiffPanelNoticeBanner({
  ptyId,
  tabId,
  leafId,
  container
}: {
  ptyId: string
  tabId: string
  leafId: string
  /** The pane element, watched for width changes. */
  container: HTMLElement
}): React.JSX.Element | null {
  const t = useTranslate()
  const paneKey = makePaneKey(tabId, leafId)
  const seen = useAppStore((state) => state.claudeDiffPanelNoticeSeen)
  const markSeen = useAppStore((state) => state.markClaudeDiffPanelNoticeSeen)
  // Why either signal: a typed claude is seen by the process read, or by its hooks.
  const baselineForeground = useAppStore((state) => state.paneForegroundAgentByPaneKey[paneKey])
  const liveForeground = useLivePaneForegroundAgent(paneKey, baselineForeground)
  const hookClaudeInPane = useAppStore(
    (state) => state.agentStatusByPaneKey.get(paneKey)?.agentType === 'claude'
  )
  const claudeInPane = liveForeground?.agent === 'claude' || hookClaudeInPane
  const mayAutoOpen = useClaudeDiffPanelMayAutoOpen(ptyId, tabId, container, claudeInPane && !seen)
  if (seen || !mayAutoOpen) {
    return null
  }
  return (
    <PaneTopWarningBanner
      title={t(
        'terminal.claudeDiffPanelNotice.title',
        "Claude Code can open its own diff panel beside the chat in wide terminals. That panel is Claude's, not Orca's."
      )}
      body={t(
        'terminal.claudeDiffPanelNotice.body',
        'To hide it, type /diff in Claude Code. Claude remembers that choice for later sessions.'
      )}
      primaryAction={
        <Button type="button" variant="outline" size="xs" onClick={markSeen}>
          {t('terminal.claudeDiffPanelNotice.gotIt', 'Got it')}
        </Button>
      }
    />
  )
}
