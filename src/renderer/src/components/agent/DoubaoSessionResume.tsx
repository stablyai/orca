import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import {
  resumeDoubaoSessionById,
  sessionClaimHost,
  supportsDoubaoSessionResume
} from '@/lib/agent-session/resume/history/resume-session-by-id'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeAgentProviderSession } from '../../../../shared/agent-session/lifecycle/agent-session-resume'

export function DoubaoSessionResume({
  worktreeId,
  executionHostId,
  disabled,
  onResumed
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId
  disabled?: boolean
  onResumed: () => void
}) {
  const host = useAppStoreFields(workspaceOwnerKeys, (state) =>
    sessionClaimHost(state, worktreeId, executionHostId)
  )
  const [supportedHost, setSupportedHost] = useState<ExecutionHostId | null>(null)
  useEffect(() => {
    let current = true
    if (host) {
      void supportsDoubaoSessionResume(host).then((supported) => {
        if (current) {
          setSupportedHost(supported ? host : null)
        }
      })
    }
    return () => {
      current = false
    }
  }, [host])
  const t = useTranslate()
  const [value, setValue] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const running = useRef(false)
  const providerSession = normalizeAgentProviderSession({ key: 'session_id', id: value })
  const ready = !disabled && !pending && Boolean(providerSession)
  const label = t('agentPicker.doubaoSessionId', 'Session ID shown by Doubao on exit')
  const resume = async () => {
    if (!host || !ready || !providerSession || running.current) {
      return
    }
    running.current = true
    setPending(true)
    setError('')
    try {
      await resumeDoubaoSessionById(worktreeId, executionHostId, host, providerSession)
      onResumed()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
    running.current = false
    setPending(false)
  }
  if (!host || supportedHost !== host) {
    return null
  }
  return (
    <div
      className="border-t border-border px-2.5 py-2 text-xs"
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost-muted-disclosure" size="xs" className="group">
            <ChevronRight className="size-3 group-data-[state=open]:rotate-90" />
            {t('agentPicker.resumeById', 'Resume a session by ID')}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mt-2 flex items-center gap-2">
            <Input
              aria-label={label}
              placeholder={label}
              value={value}
              maxLength={512}
              inputMode="numeric"
              autoComplete="off"
              disabled={disabled || pending}
              className="h-8 min-w-0 flex-1"
              onChange={(event) => {
                setValue(event.target.value)
                setError('')
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !isImeOwnedKeyboardEvent(event)) {
                  event.preventDefault()
                  void resume()
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!ready}
              onClick={() => void resume()}
            >
              {t('agentPicker.resumeTerminal', 'Resume')}
            </Button>
          </div>
          {error ? (
            <p role="alert" className="mt-1.5 text-destructive">
              {error}
            </p>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
