import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { listServerUnsavedFiles } from './server-unsaved-files'

/** Says how many files lose unsaved text when this server is removed; nothing when none do. */
export function ServerUnsavedTextsNotice({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [count, setCount] = useState(0)

  useEffect(() => {
    let current = true
    void listServerUnsavedFiles(environmentId).then((files) => {
      if (current) {
        setCount(files.size)
      }
    })
    return () => {
      current = false
    }
  }, [environmentId])

  if (count === 0) {
    return null
  }
  return (
    <div className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        {t(
          'components.workspace.delete.unsavedEdits.discardedWithServer',
          'Unsaved edits in {{count}} files on this host will be discarded.',
          {
            count,
            defaultValue_one: 'Unsaved edits in {{count}} file on this host will be discarded.'
          }
        )}
      </div>
    </div>
  )
}
