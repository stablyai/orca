import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  CodexHookReviewAction,
  CodexHookReviewResult
} from '../../../../../../shared/agent-session/requests/approvals/codex-hook-review'

function hookEventLabel(event: string, t: Translate): string {
  switch (event) {
    case 'preModelRequest':
      return t('components.native-chat.hookReview.events.preModelRequest', 'Before a model request')
    case 'postModelRequest':
      return t('components.native-chat.hookReview.events.postModelRequest', 'After a model request')
    case 'preToolUse':
      return t('components.native-chat.hookReview.events.preToolUse', 'Before a tool runs')
    case 'postToolUse':
      return t('components.native-chat.hookReview.events.postToolUse', 'After a tool runs')
    case 'permissionRequest':
      return t(
        'components.native-chat.hookReview.events.permissionRequest',
        'When permission is requested'
      )
    case 'preCompact':
      return t('components.native-chat.hookReview.events.preCompact', 'Before context compaction')
    case 'postCompact':
      return t('components.native-chat.hookReview.events.postCompact', 'After context compaction')
    case 'sessionStart':
      return t('components.native-chat.hookReview.events.sessionStart', 'When a session starts')
    case 'sessionEnd':
      return t('components.native-chat.hookReview.events.sessionEnd', 'When a session ends')
    case 'userPromptSubmit':
      return t('components.native-chat.hookReview.events.userPromptSubmit', 'When a prompt is sent')
    case 'subagentStart':
      return t('components.native-chat.hookReview.events.subagentStart', 'When a subagent starts')
    case 'subagentStop':
      return t('components.native-chat.hookReview.events.subagentStop', 'When a subagent stops')
    case 'stop':
      return t('components.native-chat.hookReview.events.stop', 'When a turn ends')
    case 'interrupt':
      return t('components.native-chat.hookReview.events.interrupt', 'When a turn is interrupted')
    default:
      return event
  }
}

function HookReviewDialog({
  sessionId,
  onClose
}: {
  sessionId: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(true)
  const [result, setResult] = useState<CodexHookReviewResult | null>(null)
  const [saved, setSaved] = useState(false)
  const request = useCallback(
    (operation: CodexHookReviewAction): Promise<CodexHookReviewResult> =>
      callRuntimeRpc<CodexHookReviewResult>({ kind: 'local' }, 'agentSession.hookReview', {
        sessionId,
        ...operation
      }).catch(() => ({ status: operation.action === 'trust' ? 'unconfirmed' : 'failed' })),
    [sessionId]
  )
  useEffect(() => {
    let active = true
    void request({ action: 'list' }).then((value) => {
      if (active) {
        setResult(value)
        setBusy(false)
      }
    })
    return () => {
      active = false
    }
  }, [request])

  async function review(): Promise<void> {
    setBusy(true)
    setSaved(false)
    setResult(null)
    setResult(await request({ action: 'list' }))
    setBusy(false)
  }

  async function trust(reviewId: string, hookKey: string): Promise<void> {
    setBusy(true)
    setSaved(false)
    const next = await request({ action: 'trust', reviewId, hookKey })
    setResult(next.status === 'trusted' ? await request({ action: 'list' }) : next)
    setSaved(next.status === 'trusted')
    setBusy(false)
  }

  const change = {
    command: t('components.native-chat.hookReview.commandChanged', 'The command or tool changed.'),
    matcher: t(
      'components.native-chat.hookReview.matcherChanged',
      'The matching condition changed.'
    ),
    settings: t(
      'components.native-chat.hookReview.settingsChanged',
      'The execution settings changed.'
    ),
    pluginContent: t(
      'components.native-chat.hookReview.pluginChanged',
      'The plugin contents changed.'
    ),
    definition: t(
      'components.native-chat.hookReview.definitionChanged',
      'The hook definition changed. The previous definition is unavailable.'
    ),
    unknown: t(
      'components.native-chat.hookReview.unknownChange',
      'Codex detected a change. The previous contents are unavailable for comparison.'
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) {
          onClose()
        }
      }}
    >
      <DialogContent surface="security" scrollable busy={busy}>
        <DialogHeader>
          <DialogTitle>{t('components.native-chat.hookReview.open', 'Review hooks')}</DialogTitle>
          <DialogDescription>
            {t(
              'components.native-chat.hookReview.description',
              'Review what Codex will run before trusting this version.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {busy ? (
            <p role="status">{t('components.native-chat.hookReview.working', 'Checking hooks…')}</p>
          ) : null}
          {saved ? (
            <p role="status">
              {t('components.native-chat.hookReview.trusted', 'Trust saved for this version.')}
            </p>
          ) : null}
          {result?.status === 'review' && result.incomplete ? (
            <p role="status">
              {t(
                'components.native-chat.hookReview.incomplete',
                'Some hooks cannot be reviewed here.'
              )}
            </p>
          ) : null}
          {result?.status === 'review' && !result.incomplete && result.hooks.length === 0 ? (
            <p>
              {t('components.native-chat.hookReview.empty', 'No hooks in this chat need review.')}
            </p>
          ) : null}
          {result?.status === 'stale' ? (
            <p role="alert">
              {t(
                'components.native-chat.hookReview.stale',
                'The review is out of date. Check the current version again.'
              )}
            </p>
          ) : null}
          {result?.status === 'unavailable' ? (
            <p role="alert">
              {t(
                'components.native-chat.hookReview.unavailable',
                'The active Codex hook list is unavailable. Open a running Codex chat and try again.'
              )}
            </p>
          ) : null}
          {result?.status === 'failed' || result?.status === 'refused' ? (
            <p role="alert">
              {t(
                'components.native-chat.hookReview.failed',
                'The hook review could not be verified.'
              )}
            </p>
          ) : null}
          {result?.status === 'unconfirmed' ? (
            <p role="alert">
              {t(
                'components.native-chat.hookReview.unconfirmed',
                'Trust for this version may have been saved, but it could not be confirmed.'
              )}
            </p>
          ) : null}
          {result?.status === 'review'
            ? result.hooks.map((hook) => (
                <section key={hook.key} className="space-y-2 rounded-md border border-border p-3">
                  <div className="font-medium">
                    {hookEventLabel(hook.eventName, t)}
                    {hook.pluginId ? ` · ${hook.pluginId}` : ''}
                  </div>
                  <p className="break-all font-mono text-xs text-muted-foreground">
                    {hook.sourcePath}
                  </p>
                  <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-chat-code">
                    {hook.invocation}
                  </pre>
                  {hook.matcher ? (
                    <p className="break-all font-mono text-xs text-muted-foreground">
                      {t('components.native-chat.hookReview.matcher', 'Matches {{matcher}}', {
                        matcher: hook.matcher
                      })}
                    </p>
                  ) : null}
                  <p>
                    {hook.trustStatus === 'untrusted'
                      ? t(
                          'components.native-chat.hookReview.newHook',
                          'This hook has not been trusted yet.'
                        )
                      : hook.changes.map((reason) => change[reason]).join(' ')}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => void trust(result.reviewId, hook.key)}
                  >
                    {t('components.native-chat.hookReview.trust', 'Trust this version')}
                  </Button>
                </section>
              ))
            : null}
          {result && result.status !== 'review' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void review()}
            >
              {t('components.native-chat.hookReview.retry', 'Check again')}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function NativeChatCodexHookReview({ sessionId }: { sessionId: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const t = useTranslate()
  return (
    <div className="shrink-0 self-end px-3 pb-2">
      <Button type="button" variant="outline" size="xs" onClick={() => setOpen(true)}>
        {t('components.native-chat.hookReview.open', 'Review hooks')}
      </Button>
      {open ? <HookReviewDialog sessionId={sessionId} onClose={() => setOpen(false)} /> : null}
    </div>
  )
}
