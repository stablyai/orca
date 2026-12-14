import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { refreshCodexTitle } from '@/runtime/native-chat/naming/codex-title-sync'
import { useAppStore } from '@/store'
import type {
  CodexTitleChoice as Choice,
  CodexTitleConflict
} from '../../../../../shared/agent-session/conversation-naming/codex-title-sync'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'

export function codexTitleChoice(
  pane: Omit<NativeChatStructuredViewProps, 'mode'>,
  worktreeId: string | null | undefined,
  bot: boolean
) {
  return pane.agent === 'codex' && pane.isVisible && !bot ? (
    <CodexTitleChoice
      key={JSON.stringify([pane.target, pane.sessionId])}
      {...pane}
      worktreeId={worktreeId}
    />
  ) : null
}

function CodexTitleChoice({
  sessionId,
  target,
  tabId,
  worktreeId
}: Pick<NativeChatStructuredViewProps, 'sessionId' | 'target' | 'tabId'> & {
  worktreeId?: string | null
}) {
  const t = useTranslate()
  const [conflict, setConflict] = useState<CodexTitleConflict | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const alias = useAppStore(
    (s) =>
      worktreeId &&
      s.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === tabId)?.customLabel
  )
  const latest = useRef<{ choosing: boolean } | null>(null)
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const refresh = useCallback(
    async (choice?: Choice) => {
      if (latest.current?.choosing) {
        return
      }
      const ticket = { choosing: !!choice }
      latest.current = ticket
      setSaving(!!choice)
      const host =
        environmentId === null
          ? { kind: 'local' as const }
          : { kind: 'environment' as const, environmentId }
      try {
        const answer = await refreshCodexTitle(host, sessionId, choice)
        if (ticket === latest.current) {
          setConflict(answer)
          setFailed(false)
        }
      } catch {
        if (choice && ticket === latest.current) {
          setFailed(true)
          try {
            const current = await refreshCodexTitle(host, sessionId)
            if (ticket === latest.current) {
              setConflict(current)
            }
          } catch {
            // Keep the displayed choice available if the host is still unreachable.
          }
        }
      }
      if (ticket === latest.current) {
        latest.current = null
        setSaving(false)
      }
    },
    [environmentId, sessionId]
  )
  useEffect(() => {
    if (alias) {
      return
    }
    const read = () => void refresh()
    read()
    window.addEventListener('focus', read)
    return () => {
      latest.current = null
      window.removeEventListener('focus', read)
    }
  }, [alias, refresh])

  if (!conflict || alias) {
    return null
  }
  return (
    <NativeChatComposerTabStrip layout="stack">
      <div className="space-y-2 p-3">
        <p className="font-medium text-foreground">
          {t(
            'components.tab.bar.chatRename.choose',
            'Both titles changed. Choose the title to use in Orca.'
          )}
        </p>
        {(['local', 'external'] as const).map((side) => (
          <Button
            key={side}
            variant="outline"
            size="sm"
            className="h-auto w-full justify-start text-left whitespace-normal"
            disabled={saving}
            onClick={() => void refresh({ token: conflict.token, keep: side })}
          >
            <span className="shrink-0 text-muted-foreground">
              {side === 'local'
                ? t('auto.App.5096cbbc86', 'Orca')
                : t('auto.lib.agent.catalog.760bc6883d', 'Codex')}
            </span>
            <span className="min-w-0 break-all">{conflict[side]}</span>
          </Button>
        ))}
        {failed && (
          <p role="alert">
            {t('components.tab.bar.chatRename.failed', "Couldn't rename this chat")}
          </p>
        )}
      </div>
    </NativeChatComposerTabStrip>
  )
}
