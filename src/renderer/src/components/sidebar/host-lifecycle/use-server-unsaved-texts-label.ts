import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { listServerUnsavedFiles } from './server-unsaved-files'

/** Says how many files lose unsaved text when this server is removed; null when none do. */
export function useServerUnsavedTextsLabel(environmentId: string | undefined): string | null {
  const t = useTranslate()
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!environmentId) {
      return
    }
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

  return environmentId && count > 0
    ? t(
        'components.workspace.delete.unsavedEdits.discardedWithServer',
        'Unsaved edits in {{count}} files on this host will be discarded.',
        {
          count,
          defaultValue_one: 'Unsaved edits in {{count}} file on this host will be discarded.'
        }
      )
    : null
}
