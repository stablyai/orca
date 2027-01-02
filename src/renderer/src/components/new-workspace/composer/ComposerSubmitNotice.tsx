import type { WorkspaceCreateErrorDisplay } from '@/lib/workspace/creation/workspace-create-error-format'

/** Why Create is off, then what the last create ran into. */
export function ComposerSubmitNotice({
  disabledReason,
  disabledReasonId,
  createError
}: {
  disabledReason: string | undefined
  disabledReasonId: string
  createError: WorkspaceCreateErrorDisplay | null
}): React.JSX.Element {
  return (
    <>
      {disabledReason ? (
        <p id={disabledReasonId} className="text-xs text-muted-foreground">
          {disabledReason}
        </p>
      ) : null}
      {createError ? (
        <div
          role="alert"
          className="wrap-anywhere rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {createError.help ? (
            <div className="space-y-1">
              <p className="font-medium">{createError.title}</p>
              <p>{createError.message}</p>
              <p className="text-destructive/85">{createError.help}</p>
            </div>
          ) : (
            createError.message
          )}
        </div>
      ) : null}
    </>
  )
}
