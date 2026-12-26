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
    let newestRead = 0
    let known = 0
    const read = async (): Promise<void> => {
      newestRead += 1
      const thisRead = newestRead
      const { files, isComplete } = await listServerUnsavedFiles(environmentId)
      if (thisRead === newestRead) {
        known = isComplete ? files.size : Math.max(known, files.size)
        setCount(known)
      }
    }
    // Another window can save or edit these files while the confirmation is open.
    const refresh = (): void => void read()
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      newestRead = 0
      window.removeEventListener('focus', refresh)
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
