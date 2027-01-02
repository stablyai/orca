import { AlertTriangle } from 'lucide-react'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { useLostCommitMessagesLabel } from './use-lost-commit-messages-label'
import { useServerUnsavedTextsLabel } from './use-server-unsaved-texts-label'

/** Texts kept on this computer that go with a host; null while the host's workspaces stay. */
export function RemovedHostTextsNotice({
  hostId
}: {
  hostId: ExecutionHostId | null
}): React.JSX.Element | null {
  const host = parseExecutionHostId(hostId)
  const files = useServerUnsavedTextsLabel(
    host?.kind === 'runtime' ? host.environmentId : undefined
  )
  const commitMessages = useLostCommitMessagesLabel(hostId)
  if (!files && !commitMessages) {
    return null
  }
  return (
    <div className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-0.5">
        {files ? <p>{files}</p> : null}
        {commitMessages ? <p>{commitMessages}</p> : null}
      </div>
    </div>
  )
}
