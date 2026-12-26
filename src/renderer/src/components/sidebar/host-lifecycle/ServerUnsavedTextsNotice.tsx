import { AlertTriangle } from 'lucide-react'
import { useServerUnsavedTextsLabel } from './use-server-unsaved-texts-label'

export function ServerUnsavedTextsNotice({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element | null {
  const label = useServerUnsavedTextsLabel(environmentId)
  if (!label) {
    return null
  }
  return (
    <div className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">{label}</div>
    </div>
  )
}
