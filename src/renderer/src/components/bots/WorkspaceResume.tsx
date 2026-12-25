import { useState, useRef, type RefObject } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botErrorText } from './bot-presentation'

type Props = {
  groupId: string
  threadId?: string
  rootId: string
  operationId: string
  name: string
  originalWorkspace?: string
  currentPermission?: string
}

async function runWorkspaceResumeRequest(args: {
  lock: RefObject<boolean>
  done: boolean
  request: { groupId: string; threadId?: string; rootId: string; operationId: string }
  approval: string | undefined
  setBusy: (v: boolean) => void
  setError: (v: string) => void
  setApproval: (v: string | undefined) => void
  setOriginalWorkspace: (v: string | undefined) => void
  setCurrentPermission: (v: string | undefined) => void
  setDone: (v: boolean) => void
}) {
  if (args.lock.current || args.done) {
    return
  }
  args.lock.current = true
  args.setBusy(true)
  args.setError('')
  try {
    const result = await callBotRpc<
      | { approval: string; originalWorkspace?: string; currentPermission?: string }
      | { operationId: string }
    >({ hostId: 'local' }, 'bots.groups.workspace.resume', {
      ...args.request,
      approval: args.approval
    })
    if ('approval' in result) {
      args.setApproval(result.approval)
      args.setOriginalWorkspace(result.originalWorkspace)
      if (result.currentPermission) {
        args.setCurrentPermission(result.currentPermission)
      }
    } else {
      args.setDone(true)
    }
  } catch (err) {
    args.setApproval(undefined)
    args.setError(botErrorText(err))
  } finally {
    args.lock.current = false
    args.setBusy(false)
  }
}

export function WorkspaceResume({
  name,
  originalWorkspace: initialWorkspace,
  currentPermission: initialPermission,
  ...request
}: Props) {
  const t = useTranslate()
  const [approval, setApproval] = useState<string>()
  const [originalWorkspace, setOriginalWorkspace] = useState(initialWorkspace)
  const [currentPermission, setCurrentPermission] = useState(initialPermission)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)

  if (done) {
    return null
  }
  const permissionLabel =
    currentPermission === 'write-ask'
      ? t('bots.groups.workspace.permissionAsk', 'Write enabled (Codex Ask)')
      : currentPermission || t('bots.groups.workspace.unknown', 'Activity needs verification.')
  const workspaceLabel =
    originalWorkspace ??
    t('bots.groups.workspace.originalUnavailable', 'Original workspace unavailable')
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {originalWorkspace || currentPermission || approval ? (
        <span className="text-muted-foreground">
          {t(
            'bots.groups.workspace.resumeContext',
            'Original directory: {{workspace}} · Current permission: {{permission}}',
            {
              workspace: workspaceLabel,
              permission: permissionLabel
            }
          )}
        </span>
      ) : null}
      <Button
        size="sm"
        disabled={busy}
        onClick={() =>
          void runWorkspaceResumeRequest({
            lock,
            done,
            request,
            approval,
            setBusy,
            setError,
            setApproval,
            setOriginalWorkspace,
            setCurrentPermission,
            setDone
          })
        }
      >
        {approval
          ? t(
              'bots.groups.workspace.approveResume',
              'Approve {{name}} once in the original workspace',
              { name }
            )
          : t('bots.groups.workspace.resume', 'Resume original request for {{name}}', { name })}
      </Button>
      {approval ? (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setApproval(undefined)}>
          {t('bots.groups.workspace.cancel', 'Cancel')}
        </Button>
      ) : null}
      {error ? <span role="alert">{error}</span> : null}
    </div>
  )
}
